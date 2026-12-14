// village-master.js
// Centralized Village Master database, duplicate prevention, transaction dropdown,
// App Settings management (Admin-only edit/deactivate/merge/historical spelling fix),
// and Analytics Village ID lookup helpers.

import { db } from './firebase-config.js';
import {
    collection,
    doc,
    getDocs,
    addDoc,
    updateDoc,
    query,
    where,
    orderBy,
    limit,
    startAfter,
    onSnapshot,
    writeBatch,
    getCountFromServer
} from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";

const VILLAGES_COLLECTION = 'villages';
const TXNS_COLLECTION = 'daily_transactions';

let _villagesCache = [];
let _villagesLoaded = false;
let _villagesLoadPromise = null;
let _villagesUnsub = null;
const _subscribers = new Set();

export function normalizeVillageName(str) {
    return String(str || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function formatVillageTitleCase(str) {
    return String(str || '')
        .trim()
        .replace(/\s+/g, ' ')
        .split(' ')
        .filter(Boolean)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ');
}

export function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function isCurrentUserAdmin() {
    const role = (typeof window !== 'undefined' && window.authGet)
        ? window.authGet('userRole')
        : (typeof localStorage !== 'undefined' ? (localStorage.getItem('auth_userRole') || sessionStorage.getItem('userRole')) : '');
    return role === 'admin';
}

export function getCurrentEmployeeName() {
    if (typeof window !== 'undefined' && window.authGet) {
        return window.authGet('username') || window.authGet('userEmail') || 'Employee';
    }
    if (typeof localStorage !== 'undefined') {
        return localStorage.getItem('auth_username') || localStorage.getItem('auth_userEmail') || sessionStorage.getItem('username') || 'Employee';
    }
    return 'Employee';
}

function levenshteinDistance(a, b) {
    const s = String(a || '');
    const t = String(b || '');
    const m = s.length;
    const n = t.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
        for (let j = 1; j <= n; j++) {
            const cost = s[i - 1] === t[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost
            );
        }
    }
    return dp[m][n];
}

/**
 * Checks for exact duplicates (case-insensitive & space-collapsed) and similar village suggestions.
 * Does NOT auto-merge genuinely different villages.
 */
export function findSimilarVillages(inputName, villagesList = _villagesCache, excludeId = null) {
    const norm = normalizeVillageName(inputName);
    if (!norm) return { normalized: '', exactMatch: null, similarList: [] };

    const activePool = (villagesList || []).filter(v => !v.mergedIntoId && String(v.id) !== String(excludeId || ''));
    let exactMatch = null;
    const similarList = [];

    for (const v of activePool) {
        const vNorm = normalizeVillageName(v.nameNormalized || v.name);
        if (!vNorm) continue;
        if (vNorm === norm) {
            exactMatch = v;
            continue;
        }
        const maxDist = Math.max(vNorm.length, norm.length) >= 6 ? 2 : 1;
        const dist = levenshteinDistance(norm, vNorm);
        const isPrefixOrSub = (norm.length >= 3 && vNorm.includes(norm)) || (vNorm.length >= 3 && norm.includes(vNorm));
        if (isPrefixOrSub || (norm.length >= 3 && dist <= maxDist)) {
            similarList.push(v);
        }
    }

    return {
        normalized: norm,
        exactMatch,
        similarList: similarList.slice(0, 6)
    };
}

function sortVillages(list) {
    return [...(list || [])].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}

function notifySubscribers() {
    const snapshot = sortVillages(_villagesCache.filter(v => !v.mergedIntoId));
    _subscribers.forEach(cb => {
        try {
            cb(snapshot);
        } catch (err) {
            console.error('[VillageMaster] Subscriber error:', err);
        }
    });
}

export function getCachedVillages({ includeInactive = true } = {}) {
    const list = _villagesCache.filter(v => !v.mergedIntoId && (includeInactive || v.active !== false));
    return sortVillages(list);
}

export function subscribeVillages(callback) {
    if (typeof callback !== 'function') return () => {};
    _subscribers.add(callback);

    if (!_villagesUnsub && db) {
        try {
            const q = collection(db, VILLAGES_COLLECTION);
            _villagesUnsub = onSnapshot(q, (snap) => {
                _villagesCache = snap.docs.map(d => {
                    const data = d.data() || {};
                    return {
                        ...data,
                        id: data.id || d.id,
                        firebaseId: d.id,
                        active: data.active !== false
                    };
                });
                _villagesLoaded = true;
                notifySubscribers();
            }, (err) => {
                console.error('[VillageMaster] onSnapshot error:', err);
            });
        } catch (e) {
            console.error('[VillageMaster] Failed to attach onSnapshot:', e);
        }
    }

    if (_villagesLoaded) {
        callback(getCachedVillages({ includeInactive: true }));
    } else {
        loadVillages().then(() => callback(getCachedVillages({ includeInactive: true }))).catch(() => {});
    }

    return () => {
        _subscribers.delete(callback);
    };
}

export async function loadVillages(forceRefresh = false) {
    if (!db) return [];
    if (!forceRefresh && _villagesLoaded) {
        return getCachedVillages({ includeInactive: true });
    }
    if (_villagesLoadPromise && !forceRefresh) {
        return _villagesLoadPromise;
    }
    _villagesLoadPromise = (async () => {
        try {
            const snap = await getDocs(collection(db, VILLAGES_COLLECTION));
            _villagesCache = snap.docs.map(d => {
                const data = d.data() || {};
                return {
                    ...data,
                    id: data.id || d.id,
                    firebaseId: d.id,
                    active: data.active !== false
                };
            });
            _villagesLoaded = true;
            notifySubscribers();
            return getCachedVillages({ includeInactive: true });
        } catch (err) {
            console.error('[VillageMaster] Error loading villages:', err);
            return getCachedVillages({ includeInactive: true });
        } finally {
            _villagesLoadPromise = null;
        }
    })();
    return _villagesLoadPromise;
}

/**
 * Creates a new village in centralized Village Master DB.
 * Any employee or admin may add a village (no approval required).
 */
export async function createVillage({ name, gramPanchayat = '', district = '', pinCode = '' }) {
    if (!db) throw new Error('Database not connected.');
    const cleanName = formatVillageTitleCase(name);
    const norm = normalizeVillageName(cleanName);
    if (!cleanName || !norm) {
        throw new Error('Please enter Village Name.');
    }

    const cleanPin = String(pinCode || '').replace(/[^0-9]/g, '').slice(0, 6);
    if (cleanPin && cleanPin.length !== 6) {
        throw new Error('PIN Code must be 6 digits.');
    }

    // Live check against Firestore to prevent concurrent exact duplicates
    const liveList = await loadVillages(true);
    const { exactMatch } = findSimilarVillages(cleanName, liveList);
    if (exactMatch) {
        const statusHint = exactMatch.active === false ? ' (currently Inactive — ask Admin to reactivate it)' : '';
        const err = new Error(`"${exactMatch.name}" already exists in Village Master${statusHint}.`);
        err.code = 'DUPLICATE_VILLAGE';
        err.existingVillage = exactMatch;
        throw err;
    }

    const nowIso = new Date().toISOString();
    const payload = {
        name: cleanName,
        nameNormalized: norm,
        gramPanchayat: formatVillageTitleCase(gramPanchayat),
        district: formatVillageTitleCase(district),
        pinCode: cleanPin,
        active: true,
        createdBy: getCurrentEmployeeName(),
        createdByRole: isCurrentUserAdmin() ? 'admin' : 'user',
        createdAt: nowIso,
        updatedAt: nowIso
    };

    const docRef = await addDoc(collection(db, VILLAGES_COLLECTION), payload);
    await updateDoc(doc(db, VILLAGES_COLLECTION, docRef.id), { id: docRef.id });

    const created = { ...payload, id: docRef.id, firebaseId: docRef.id };
    if (!_villagesCache.some(v => v.id === docRef.id)) {
        _villagesCache.push(created);
    }
    _villagesLoaded = true;
    notifySubscribers();
    return created;
}

/**
 * Admin-only: Edit an existing village record and sync its display name on linked transactions.
 */
export async function updateVillage(villageId, { name, gramPanchayat = '', district = '', pinCode = '' }) {
    if (!db) throw new Error('Database not connected.');
    if (!isCurrentUserAdmin()) {
        throw new Error('Only Admin can edit existing village details.');
    }
    const cleanName = formatVillageTitleCase(name);
    const norm = normalizeVillageName(cleanName);
    if (!cleanName || !norm) {
        throw new Error('Please enter Village Name.');
    }
    const cleanPin = String(pinCode || '').replace(/[^0-9]/g, '').slice(0, 6);
    if (cleanPin && cleanPin.length !== 6) {
        throw new Error('PIN Code must be 6 digits.');
    }

    const liveList = await loadVillages(true);
    const existing = liveList.find(v => String(v.id) === String(villageId));
    if (!existing) throw new Error('Village record not found.');

    const { exactMatch } = findSimilarVillages(cleanName, liveList, villageId);
    if (exactMatch) {
        throw new Error(`Another village "${exactMatch.name}" already exists. Use Merge Duplicate Villages if needed.`);
    }

    const nowIso = new Date().toISOString();
    const updates = {
        name: cleanName,
        nameNormalized: norm,
        gramPanchayat: formatVillageTitleCase(gramPanchayat),
        district: formatVillageTitleCase(district),
        pinCode: cleanPin,
        updatedAt: nowIso,
        updatedBy: getCurrentEmployeeName()
    };

    await updateDoc(doc(db, VILLAGES_COLLECTION, existing.firebaseId || villageId), updates);

    // Sync standardized address display name onto transactions carrying this villageId
    if (existing.name !== cleanName) {
        await batchUpdateTransactionsForVillageId(existing.id, {
            villageId: existing.id,
            address: cleanName
        });
    }

    await loadVillages(true);
    return { ...existing, ...updates };
}

/**
 * Admin-only: Deactivate or Reactivate a village record.
 */
export async function setVillageActive(villageId, isActive) {
    if (!db) throw new Error('Database not connected.');
    if (!isCurrentUserAdmin()) {
        throw new Error('Only Admin can deactivate or activate villages.');
    }
    const liveList = await loadVillages(true);
    const existing = liveList.find(v => String(v.id) === String(villageId));
    if (!existing) throw new Error('Village record not found.');

    const updates = {
        active: Boolean(isActive),
        updatedAt: new Date().toISOString(),
        updatedBy: getCurrentEmployeeName()
    };
    await updateDoc(doc(db, VILLAGES_COLLECTION, existing.firebaseId || villageId), updates);
    await loadVillages(true);
    return { ...existing, ...updates };
}

async function batchUpdateTransactionsForVillageId(sourceVillageId, fieldUpdates) {
    const q = query(collection(db, TXNS_COLLECTION), where('villageId', '==', String(sourceVillageId)));
    const snap = await getDocs(q);
    if (snap.empty) return 0;

    let updated = 0;
    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 400) {
        const chunk = docs.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach(d => {
            const data = d.data() || {};
            const patch = { ...fieldUpdates };
            if (!data.legacyAddress && data.address) {
                patch.legacyAddress = data.address;
            }
            batch.update(doc(db, TXNS_COLLECTION, d.id), patch);
            updated++;
        });
        await batch.commit();
    }
    return updated;
}

/**
 * Admin-only: Merge a duplicate village into a target Master Village.
 * Re-assigns all daily_transactions with sourceVillageId -> targetVillageId & target.name.
 */
export async function mergeVillages(sourceVillageId, targetVillageId) {
    if (!db) throw new Error('Database not connected.');
    if (!isCurrentUserAdmin()) {
        throw new Error('Only Admin can merge duplicate villages.');
    }
    if (!sourceVillageId || !targetVillageId || String(sourceVillageId) === String(targetVillageId)) {
        throw new Error('Please choose two different villages to merge.');
    }

    const liveList = await loadVillages(true);
    const source = liveList.find(v => String(v.id) === String(sourceVillageId));
    const target = liveList.find(v => String(v.id) === String(targetVillageId));
    if (!source || !target) throw new Error('Selected source or target village not found.');
    if (target.mergedIntoId) throw new Error('Cannot merge into an already merged village.');

    const migratedCount = await batchUpdateTransactionsForVillageId(source.id, {
        villageId: target.id,
        address: target.name
    });

    const nowIso = new Date().toISOString();
    await updateDoc(doc(db, VILLAGES_COLLECTION, source.firebaseId || source.id), {
        active: false,
        mergedIntoId: target.id,
        mergedIntoName: target.name,
        mergedAt: nowIso,
        mergedBy: getCurrentEmployeeName(),
        updatedAt: nowIso
    });

    await loadVillages(true);
    return { migratedCount, source, target };
}

/**
 * Admin tool helper: Scan historical transactions (without villageId) for unlinked village spellings.
 */
export function groupHistoricalUnlinkedSpellings(txns = []) {
    const groups = new Map();
    (txns || []).forEach(t => {
        if (t.villageId && String(t.villageId).trim() !== '') return;
        const raw = String(t.address || '').trim();
        if (!raw) return;
        const norm = normalizeVillageName(raw);
        if (!groups.has(norm)) {
            groups.set(norm, {
                normalized: norm,
                displaySample: formatVillageTitleCase(raw),
                rawVariants: new Set([raw]),
                txnIds: [t.id],
                count: 1,
                totalVolume: parseFloat(t.amount || 0) || 0,
                latestDate: t.date || ''
            });
        } else {
            const g = groups.get(norm);
            g.rawVariants.add(raw);
            if (t.id) g.txnIds.push(t.id);
            g.count++;
            g.totalVolume += parseFloat(t.amount || 0) || 0;
            if (t.date && (!g.latestDate || t.date > g.latestDate)) g.latestDate = t.date;
        }
    });
    return Array.from(groups.values())
        .map(g => ({ ...g, rawVariants: Array.from(g.rawVariants) }))
        .sort((a, b) => b.count - a.count);
}

/**
 * Admin-only: Map selected historical unlinked transactions onto a Master Village ID.
 * Preserves legacyAddress on each updated transaction for full auditability.
 */
export async function mapHistoricalTxnsToVillage(txnsList, targetVillageId) {
    if (!db) throw new Error('Database not connected.');
    if (!isCurrentUserAdmin()) {
        throw new Error('Only Admin can map historical village spellings.');
    }
    const liveList = await loadVillages(false);
    const target = liveList.find(v => String(v.id) === String(targetVillageId) && !v.mergedIntoId);
    if (!target) throw new Error('Target Master Village not found.');

    const docsToUpdate = (txnsList || []).filter(t => t && t.id && (!t.villageId || String(t.villageId).trim() === ''));
    let updated = 0;
    for (let i = 0; i < docsToUpdate.length; i += 400) {
        const chunk = docsToUpdate.slice(i, i + 400);
        const batch = writeBatch(db);
        chunk.forEach(t => {
            const patch = {
                villageId: target.id,
                address: target.name
            };
            if (!t.legacyAddress && t.address) {
                patch.legacyAddress = t.address;
            }
            batch.update(doc(db, TXNS_COLLECTION, String(t.id)), patch);
            updated++;
        });
        await batch.commit();
    }
    return { updated, target };
}

/**
 * Shared Add/Edit Village Modal controller (used by Daily Txn & App Settings).
 */
export function ensureVillageModalDOM() {
    if (document.getElementById('village-master-modal')) return;
    const modalHtml = `
    <div id="village-master-modal" class="hidden fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4">
        <div class="absolute inset-0 bg-slate-950/70 backdrop-blur-sm" id="vm-modal-backdrop"></div>
        <div class="relative w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl border border-primary/20 shadow-2xl overflow-hidden animate-in zoom-in duration-200">
            <div class="px-5 py-4 border-b border-primary/15 bg-gradient-to-r from-indigo-600/15 via-primary/15 to-purple-600/15 flex items-center justify-between">
                <div class="flex items-center gap-3">
                    <div class="size-9 rounded-xl bg-primary/15 border border-primary/25 flex items-center justify-center text-primary dark:text-purple-300">
                        <span class="material-symbols-outlined text-xl">add_location_alt</span>
                    </div>
                    <div>
                        <h3 id="vm-modal-title" class="text-sm sm:text-base font-black text-slate-900 dark:text-white tracking-tight">Add New Village</h3>
                        <p id="vm-modal-subtitle" class="text-[11px] text-slate-500 dark:text-slate-400">Saved immediately to central Village Master</p>
                    </div>
                </div>
                <button type="button" id="vm-modal-close" class="size-8 rounded-lg hover:bg-primary/10 text-slate-500 dark:text-slate-400 flex items-center justify-center transition-colors">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
            </div>
            <form id="vm-modal-form" class="p-5 space-y-4">
                <input type="hidden" id="vm-edit-id" value="">
                <div>
                    <label class="block text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400 mb-1.5">Village Name <span class="text-rose-500">*</span></label>
                    <input id="vm-input-name" type="text" required placeholder="e.g. Tongpal" autocomplete="off"
                        class="capitalize w-full px-3.5 py-2.5 rounded-xl text-sm font-semibold border border-primary/20 bg-slate-50 dark:bg-background-dark/60 text-slate-900 dark:text-white focus:ring-2 focus:ring-primary/25 focus:border-primary outline-none transition-all">
                    <div id="vm-duplicate-warning" class="hidden mt-2 p-2.5 rounded-xl text-xs"></div>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                        <label class="block text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400 mb-1.5">Gram Panchayat <span class="text-[9px] font-medium text-slate-400">(Optional)</span></label>
                        <input id="vm-input-gp" type="text" placeholder="e.g. Tongpal" autocomplete="off"
                            class="capitalize w-full px-3 py-2 rounded-xl text-sm font-medium border border-primary/20 bg-slate-50 dark:bg-background-dark/60 text-slate-900 dark:text-white focus:ring-2 focus:ring-primary/25 focus:border-primary outline-none transition-all">
                    </div>
                    <div>
                        <label class="block text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400 mb-1.5">District <span class="text-[9px] font-medium text-slate-400">(Optional)</span></label>
                        <input id="vm-input-district" type="text" placeholder="e.g. Sukma" autocomplete="off"
                            class="capitalize w-full px-3 py-2 rounded-xl text-sm font-medium border border-primary/20 bg-slate-50 dark:bg-background-dark/60 text-slate-900 dark:text-white focus:ring-2 focus:ring-primary/25 focus:border-primary outline-none transition-all">
                    </div>
                </div>
                <div>
                    <label class="block text-[10px] font-black uppercase tracking-widest text-slate-500 dark:text-slate-400 mb-1.5">PIN Code <span class="text-[9px] font-medium text-slate-400">(Optional)</span></label>
                    <input id="vm-input-pin" type="text" maxlength="6" inputmode="numeric" placeholder="e.g. 494115" autocomplete="off"
                        class="w-full px-3.5 py-2 rounded-xl text-sm font-mono font-semibold border border-primary/20 bg-slate-50 dark:bg-background-dark/60 text-slate-900 dark:text-white focus:ring-2 focus:ring-primary/25 focus:border-primary outline-none transition-all">
                </div>
                <div id="vm-form-error" class="hidden p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 text-xs font-bold"></div>
                <div class="flex items-center gap-3 pt-2">
                    <button type="button" id="vm-modal-cancel" class="flex-1 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
                        Cancel
                    </button>
                    <button type="submit" id="vm-modal-save" class="flex-1 px-4 py-2.5 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-black tracking-wide shadow-lg shadow-primary/25 active:scale-95 transition-all flex items-center justify-center gap-1.5">
                        <span class="material-symbols-outlined text-base">save</span>
                        <span id="vm-modal-save-text">Save Village</span>
                    </button>
                </div>
            </form>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

let _activeModalSuccessCb = null;
let _activeModalKeydownHandler = null;

export function openVillageModal({ mode = 'add', initialName = '', village = null, onSuccess = null } = {}) {
    ensureVillageModalDOM();
    _activeModalSuccessCb = onSuccess;

    const modal = document.getElementById('village-master-modal');
    const titleEl = document.getElementById('vm-modal-title');
    const subEl = document.getElementById('vm-modal-subtitle');
    const saveTextEl = document.getElementById('vm-modal-save-text');
    const saveBtn = document.getElementById('vm-modal-save');
    const editIdEl = document.getElementById('vm-edit-id');
    const nameEl = document.getElementById('vm-input-name');
    const gpEl = document.getElementById('vm-input-gp');
    const distEl = document.getElementById('vm-input-district');
    const pinEl = document.getElementById('vm-input-pin');
    const warnEl = document.getElementById('vm-duplicate-warning');
    const errEl = document.getElementById('vm-form-error');
    const form = document.getElementById('vm-modal-form');

    if (mode === 'edit' && village) {
        titleEl.textContent = 'Edit Village Details';
        subEl.textContent = `Village ID: ${village.id}`;
        saveTextEl.textContent = 'Update Village';
        editIdEl.value = village.id || '';
        nameEl.value = village.name || '';
        gpEl.value = village.gramPanchayat || '';
        distEl.value = village.district || 'Sukma';
        pinEl.value = village.pinCode || '494115';
    } else {
        titleEl.textContent = 'Add New Village';
        subEl.textContent = 'Immediately available to all employees (no approval needed)';
        saveTextEl.textContent = 'Save Village';
        editIdEl.value = '';
        nameEl.value = formatVillageTitleCase(initialName);
        gpEl.value = '';
        distEl.value = 'Sukma';
        pinEl.value = '494115';
    }

    if (errEl) {
        errEl.classList.add('hidden');
        errEl.textContent = '';
    }

    const updateSimilarityBanner = () => {
        if (!warnEl || !nameEl) return;
        const { exactMatch, similarList } = findSimilarVillages(nameEl.value, _villagesCache, editIdEl.value || null);
        if (exactMatch) {
            warnEl.className = 'mt-2 p-2.5 rounded-xl text-xs bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400';
            warnEl.innerHTML = `<div class="font-bold flex items-center gap-1.5"><span class="material-symbols-outlined text-sm">error</span>Exact match already exists: "${escapeHtml(exactMatch.name)}"${exactMatch.active === false ? ' (Inactive)' : ''}</div>`;
            warnEl.classList.remove('hidden');
            return;
        }
        if (similarList.length > 0) {
            warnEl.className = 'mt-2 p-2.5 rounded-xl text-xs bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300';
            const chips = similarList.map(v => `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/25 font-bold">${escapeHtml(v.name)}${v.district ? ` (${escapeHtml(v.district)})` : ''}</span>`).join(' ');
            warnEl.innerHTML = `<div class="font-bold mb-1 flex items-center gap-1"><span class="material-symbols-outlined text-sm">warning</span>Similar villages found — check before adding duplicate:</div><div class="flex flex-wrap gap-1">${chips}</div>`;
            warnEl.classList.remove('hidden');
            return;
        }
        warnEl.classList.add('hidden');
        warnEl.innerHTML = '';
    };

    loadVillages().then(updateSimilarityBanner).catch(() => {});

    nameEl.oninput = updateSimilarityBanner;
    pinEl.oninput = () => { pinEl.value = pinEl.value.replace(/[^0-9]/g, '').slice(0, 6); };

    const closeModal = () => {
        if (modal) modal.classList.add('hidden');
        if (_activeModalKeydownHandler) {
            document.removeEventListener('keydown', _activeModalKeydownHandler, true);
            _activeModalKeydownHandler = null;
        }
        _activeModalSuccessCb = null;
    };

    const handleModalKeydown = (e) => {
        if (!modal || modal.classList.contains('hidden')) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            closeModal();
            return;
        }
        if (e.key === 'Tab') {
            const focusables = Array.from(modal.querySelectorAll('input:not([disabled]):not([type="hidden"]), select:not([disabled]), button:not([disabled]), textarea:not([disabled])'))
                .filter(el => el.offsetParent !== null);
            if (focusables.length === 0) return;
            e.preventDefault();
            const idx = focusables.indexOf(document.activeElement);
            const nextIdx = e.shiftKey
                ? (idx <= 0 ? focusables.length - 1 : idx - 1)
                : (idx === -1 || idx >= focusables.length - 1 ? 0 : idx + 1);
            focusables[nextIdx].focus();
        }
    };

    if (_activeModalKeydownHandler) {
        document.removeEventListener('keydown', _activeModalKeydownHandler, true);
    }
    _activeModalKeydownHandler = handleModalKeydown;
    document.addEventListener('keydown', _activeModalKeydownHandler, true);

    document.getElementById('vm-modal-close').onclick = closeModal;
    document.getElementById('vm-modal-cancel').onclick = closeModal;
    document.getElementById('vm-modal-backdrop').onclick = closeModal;

    form.onsubmit = async (e) => {
        e.preventDefault();
        if (errEl) {
            errEl.classList.add('hidden');
            errEl.textContent = '';
        }
        const origHtml = saveBtn.innerHTML;
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<span class="material-symbols-outlined animate-spin text-base">sync</span> Saving...';

        try {
            let saved;
            if (editIdEl.value) {
                saved = await updateVillage(editIdEl.value, {
                    name: nameEl.value,
                    gramPanchayat: gpEl.value,
                    district: distEl.value,
                    pinCode: pinEl.value
                });
            } else {
                saved = await createVillage({
                    name: nameEl.value,
                    gramPanchayat: gpEl.value,
                    district: distEl.value,
                    pinCode: pinEl.value
                });
            }
            const cb = _activeModalSuccessCb;
            closeModal();
            if (typeof cb === 'function') cb(saved);
        } catch (err) {
            if (errEl) {
                errEl.textContent = err.message || 'Failed to save village.';
                errEl.classList.remove('hidden');
            }
        } finally {
            saveBtn.disabled = false;
            saveBtn.innerHTML = origHtml;
        }
    };

    modal.classList.remove('hidden');
    updateSimilarityBanner();
    setTimeout(() => nameEl && nameEl.focus(), 40);
}

// Expose safe helpers globally for non-module inspection/debugging if needed
if (typeof window !== 'undefined') {
    window.VillageMaster = {
        normalizeVillageName,
        formatVillageTitleCase,
        findSimilarVillages,
        loadVillages,
        getCachedVillages,
        createVillage,
        openVillageModal
    };
}

let _vmSettingsInitialized = false;

/**
 * Initializes the "Village Master Management" section inside App Settings (`settings-code.html`).
 * Admin can add, edit, deactivate/activate, merge duplicates, and fix historical spellings.
 */
export async function initVillageMasterSettings() {
    const root = document.getElementById('village-master-settings-section');
    if (!root) return;
    if (_vmSettingsInitialized) return;
    _vmSettingsInitialized = true;

    const isAdmin = isCurrentUserAdmin();
    const tableBody = document.getElementById('vm-settings-table-body');
    const searchInput = document.getElementById('vm-settings-search');
    const statusFilter = document.getElementById('vm-settings-status-filter');
    const statTotal = document.getElementById('vm-stat-total');
    const statActive = document.getElementById('vm-stat-active');
    const statInactive = document.getElementById('vm-stat-inactive');
    const statTxns = document.getElementById('vm-stat-txns');

    // Guard against browser password-manager autofill injecting login username into search box
    const clearAutofilledSearch = () => {
        if (searchInput && document.activeElement !== searchInput && searchInput.value) {
            searchInput.value = '';
            return true;
        }
        return false;
    };
    clearAutofilledSearch();

    const btnAdd = document.getElementById('vm-btn-add');
    const btnMerge = document.getElementById('vm-btn-merge');
    const btnFixHistory = document.getElementById('vm-btn-fix-history');

    if (!isAdmin) {
        if (btnMerge) btnMerge.classList.add('hidden');
        if (btnFixHistory) btnFixHistory.classList.add('hidden');
    }

    let allTxns = null;
    let historyLastDoc = null;
    let historyHasMore = true;
    let historySeenIds = new Set();
    let historyScanToken = 0;
    let txnCountByVillageId = new Map();
    let unlinkedNameCountByNorm = new Map();

    const recomputeTxnStats = () => {
        if (!allTxns) return;
        unlinkedNameCountByNorm = new Map();
        const partialLinkedCounts = new Map();
        let partialLinkedTotal = 0;

        allTxns.forEach(t => {
            if (t.villageId && String(t.villageId).trim() !== '') {
                const vid = String(t.villageId).trim();
                partialLinkedCounts.set(vid, (partialLinkedCounts.get(vid) || 0) + 1);
                partialLinkedTotal++;
            } else if (t.address && String(t.address).trim() !== '') {
                const norm = normalizeVillageName(t.address);
                unlinkedNameCountByNorm.set(norm, (unlinkedNameCountByNorm.get(norm) || 0) + 1);
            }
        });

        // Only replace server-side counts when full collection scan has completed
        if (!historyHasMore) {
            txnCountByVillageId = partialLinkedCounts;
            if (statTxns) statTxns.textContent = partialLinkedTotal.toLocaleString('en-IN');
        }
    };

    // Fast server-side per-village transaction count using getCountFromServer (downloads 0 txn docs)
    const loadLinkedVillageCounts = async () => {
        if (!db) return;
        try {
            const villages = getCachedVillages({ includeInactive: true });
            const nextCounts = new Map();
            let linkedTotal = 0;
            for (let i = 0; i < villages.length; i += 20) {
                const chunk = villages.slice(i, i + 20);
                const results = await Promise.all(chunk.map(async (v) => {
                    try {
                        const q = query(collection(db, TXNS_COLLECTION), where('villageId', '==', String(v.id)));
                        const snap = await getCountFromServer(q);
                        return { id: String(v.id), count: snap.data().count || 0 };
                    } catch (_) {
                        return { id: String(v.id), count: 0 };
                    }
                }));
                results.forEach(r => {
                    nextCounts.set(r.id, r.count);
                    linkedTotal += r.count;
                });
            }
            txnCountByVillageId = nextCounts;
            if (statTxns) statTxns.textContent = linkedTotal.toLocaleString('en-IN');
        } catch (err) {
            console.error('[VillageMaster] Failed to load server-side village counts:', err);
        }
    };

    // Paginated chunked scan — avoids blocking browser on 24k+ doc full collection download
    const fetchNextHistoryChunk = async (pageSize = 1000) => {
        if (!db || !historyHasMore) return { added: 0, done: true };
        const q = historyLastDoc
            ? query(collection(db, TXNS_COLLECTION), orderBy('date', 'desc'), startAfter(historyLastDoc), limit(pageSize))
            : query(collection(db, TXNS_COLLECTION), orderBy('date', 'desc'), limit(pageSize));
        const snap = await getDocs(q);
        if (!allTxns) allTxns = [];
        let added = 0;
        snap.docs.forEach(d => {
            if (!historySeenIds.has(d.id)) {
                historySeenIds.add(d.id);
                allTxns.push({ id: d.id, ...d.data() });
                added++;
            }
        });
        if (snap.docs.length > 0) {
            historyLastDoc = snap.docs[snap.docs.length - 1];
        }
        if (snap.docs.length < pageSize) {
            historyHasMore = false;
        }
        recomputeTxnStats();
        return { added, done: !historyHasMore };
    };

    const formatCreatedDate = (iso) => {
        if (!iso) return '—';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return String(iso);
        return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    };

    const renderTable = () => {
        const villages = getCachedVillages({ includeInactive: true });
        const activeCount = villages.filter(v => v.active !== false).length;
        const inactiveCount = villages.length - activeCount;

        if (statTotal) statTotal.textContent = villages.length.toLocaleString('en-IN');
        if (statActive) statActive.textContent = activeCount.toLocaleString('en-IN');
        if (statInactive) statInactive.textContent = inactiveCount.toLocaleString('en-IN');

        if (!tableBody) return;
        const term = normalizeVillageName(searchInput ? searchInput.value : '');
        const statusVal = statusFilter ? statusFilter.value : 'all';

        const filtered = villages.filter(v => {
            if (statusVal === 'active' && v.active === false) return false;
            if (statusVal === 'inactive' && v.active !== false) return false;
            if (!term) return true;
            const hay = [v.name, v.gramPanchayat, v.district, v.pinCode, v.createdBy, v.id].filter(Boolean).join(' ').toLowerCase();
            return hay.includes(term);
        });

        if (filtered.length === 0) {
            tableBody.innerHTML = `
                <tr>
                    <td colspan="11" class="px-3 py-6 text-center text-xs text-slate-400">
                        ${villages.length === 0 ? 'No villages found in Village Master. Click "+ Add New Village" to create one.' : 'No matching villages found for your search/filter.'}
                    </td>
                </tr>
            `;
            return;
        }

        tableBody.innerHTML = filtered.map((v, idx) => {
            const isActive = v.active !== false;
            const linkedCount = txnCountByVillageId.get(String(v.id)) || 0;
            const unlinkedMatch = unlinkedNameCountByNorm.get(normalizeVillageName(v.name)) || 0;
            const uidShort = String(v.id || '').slice(0, 8);

            return `
                <tr class="hover:bg-primary/5 transition-colors ${!isActive ? 'opacity-65' : ''}">
                    <td class="px-2 py-2 text-[11px] font-bold text-slate-400 text-center">${idx + 1}</td>
                    <td class="px-2.5 py-2 font-bold text-xs text-slate-800 dark:text-slate-100">${escapeHtml(v.name)}</td>
                    <td class="px-2 py-2">
                        <span title="${escapeHtml(v.id)}" class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">${escapeHtml(uidShort)}</span>
                    </td>
                    <td class="px-2 py-2 text-xs text-slate-600 dark:text-slate-300">${v.gramPanchayat ? escapeHtml(v.gramPanchayat) : '<span class="text-slate-400">—</span>'}</td>
                    <td class="px-2 py-2 text-xs text-slate-600 dark:text-slate-300">${v.district ? escapeHtml(v.district) : '<span class="text-slate-400">—</span>'}</td>
                    <td class="px-2 py-2 text-xs font-mono text-slate-600 dark:text-slate-300">${v.pinCode ? escapeHtml(v.pinCode) : '<span class="text-slate-400">—</span>'}</td>
                    <td class="px-2 py-2 text-xs text-slate-600 dark:text-slate-300 font-semibold">
                        <span class="inline-flex items-center gap-1">
                            <span class="material-symbols-outlined text-xs text-primary">person</span>
                            ${escapeHtml(v.createdBy || 'System')}
                        </span>
                    </td>
                    <td class="px-2 py-2 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">${formatCreatedDate(v.createdAt)}</td>
                    <td class="px-2 py-2 text-right">
                        <span class="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-black bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
                            ${linkedCount.toLocaleString('en-IN')}
                        </span>
                        ${unlinkedMatch > 0 ? `<div class="text-[10px] text-amber-600 dark:text-amber-400 font-semibold mt-0.5">+${unlinkedMatch} unlinked</div>` : ''}
                    </td>
                    <td class="px-2 py-2 text-center">
                        ${isActive
                            ? '<span class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">Active</span>'
                            : '<span class="inline-flex items-center px-1.5 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">Inactive</span>'}
                    </td>
                    <td class="px-2 py-2 text-right whitespace-nowrap">
                        ${isAdmin ? `
                        <div class="inline-flex items-center gap-1">
                            <button type="button" class="vm-edit-btn px-1.5 py-0.5 rounded-md text-[10.5px] font-bold bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-500 hover:text-white border border-blue-500/20 transition-colors" data-id="${escapeHtml(v.id)}" title="Edit Village">Edit</button>
                            <button type="button" class="vm-toggle-btn px-1.5 py-0.5 rounded-md text-[10.5px] font-bold ${isActive ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500 hover:text-white border-amber-500/20' : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500 hover:text-white border-emerald-500/20'} border transition-colors" data-id="${escapeHtml(v.id)}" data-next="${!isActive}">${isActive ? 'Deactivate' : 'Activate'}</button>
                            <button type="button" class="vm-merge-row-btn px-1.5 py-0.5 rounded-md text-[10.5px] font-bold bg-purple-500/10 text-purple-600 dark:text-purple-400 hover:bg-purple-500 hover:text-white border border-purple-500/20 transition-colors" data-id="${escapeHtml(v.id)}" title="Merge into another village">Merge</button>
                        </div>
                        ` : '<span class="text-[11px] text-slate-400 italic">Admin Only</span>'}
                    </td>
                </tr>
            `;
        }).join('');

        tableBody.querySelectorAll('.vm-edit-btn').forEach(btn => {
            btn.onclick = () => {
                const target = getCachedVillages({ includeInactive: true }).find(v => String(v.id) === String(btn.dataset.id));
                if (!target) return;
                openVillageModal({
                    mode: 'edit',
                    village: target,
                    onSuccess: async () => {
                        await loadLinkedVillageCounts();
                        renderTable();
                    }
                });
            };
        });

        tableBody.querySelectorAll('.vm-toggle-btn').forEach(btn => {
            btn.onclick = async () => {
                const vid = btn.dataset.id;
                const nextActive = btn.dataset.next === 'true';
                const target = getCachedVillages({ includeInactive: true }).find(v => String(v.id) === String(vid));
                const actionWord = nextActive ? 'Activate' : 'Deactivate';
                if (typeof Swal !== 'undefined') {
                    const res = await Swal.fire({
                        icon: 'question',
                        title: `${actionWord} "${target?.name || 'Village'}"?`,
                        text: nextActive
                            ? 'Employees will be able to select this village again.'
                            : 'Deactivated villages are hidden from new Transaction Entry dropdowns, while past analytics remain preserved.',
                        showCancelButton: true,
                        confirmButtonText: `Yes, ${actionWord}`,
                        confirmButtonColor: nextActive ? '#10b981' : '#f59e0b'
                    });
                    if (!res.isConfirmed) return;
                }
                btn.disabled = true;
                try {
                    await setVillageActive(vid, nextActive);
                    renderTable();
                } catch (err) {
                    alert(err.message || 'Action failed');
                } finally {
                    btn.disabled = false;
                }
            };
        });

        tableBody.querySelectorAll('.vm-merge-row-btn').forEach(btn => {
            btn.onclick = () => openMergeModal(btn.dataset.id);
        });
    };

    const openMergeModal = (preselectSourceId = '') => {
        if (!isAdmin) return;
        const modal = document.getElementById('vm-merge-modal');
        const srcSelect = document.getElementById('vm-merge-source');
        const tgtSelect = document.getElementById('vm-merge-target');
        const previewEl = document.getElementById('vm-merge-preview');
        const errEl = document.getElementById('vm-merge-error');
        const confirmBtn = document.getElementById('vm-merge-confirm');
        if (!modal || !srcSelect || !tgtSelect) return;

        const villages = getCachedVillages({ includeInactive: true });
        const buildOptions = (selectedId) => {
            return '<option value="">-- Select Village --</option>' + villages.map(v => {
                const cnt = txnCountByVillageId.get(String(v.id)) || 0;
                const label = `${escapeHtml(v.name)}${v.active === false ? ' [Inactive]' : ''} (${cnt} txns)`;
                return `<option value="${escapeHtml(v.id)}" ${String(selectedId) === String(v.id) ? 'selected' : ''}>${label}</option>`;
            }).join('');
        };

        srcSelect.innerHTML = buildOptions(preselectSourceId);
        tgtSelect.innerHTML = buildOptions('');
        if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }

        const updatePreview = () => {
            if (!previewEl) return;
            const sid = srcSelect.value;
            const tid = tgtSelect.value;
            if (!sid || !tid) {
                previewEl.textContent = 'Select duplicate source village and target master village to preview migration.';
                return;
            }
            if (sid === tid) {
                previewEl.textContent = 'Source and Target must be different villages.';
                return;
            }
            const sObj = villages.find(v => String(v.id) === String(sid));
            const tObj = villages.find(v => String(v.id) === String(tid));
            const cnt = txnCountByVillageId.get(String(sid)) || 0;
            previewEl.innerHTML = `<strong>${cnt}</strong> linked transaction(s) from <strong>"${escapeHtml(sObj?.name || '')}"</strong> will move permanently into <strong>"${escapeHtml(tObj?.name || '')}"</strong>, and the duplicate source record will be archived.`;
        };

        srcSelect.onchange = updatePreview;
        tgtSelect.onchange = updatePreview;
        updatePreview();

        const closeMerge = () => modal.classList.add('hidden');
        document.getElementById('vm-merge-close').onclick = closeMerge;
        document.getElementById('vm-merge-cancel').onclick = closeMerge;
        document.getElementById('vm-merge-backdrop').onclick = closeMerge;

        confirmBtn.onclick = async () => {
            if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
            const sid = srcSelect.value;
            const tid = tgtSelect.value;
            if (!sid || !tid || sid === tid) {
                if (errEl) {
                    errEl.textContent = 'Please select two different villages.';
                    errEl.classList.remove('hidden');
                }
                return;
            }
            const orig = confirmBtn.innerHTML;
            confirmBtn.disabled = true;
            confirmBtn.innerHTML = '<span class="material-symbols-outlined animate-spin text-sm">sync</span> Merging...';
            try {
                const res = await mergeVillages(sid, tid);
                await loadLinkedVillageCounts();
                renderTable();
                closeMerge();
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'success',
                        title: 'Villages Merged',
                        text: `Moved ${res.migratedCount} transaction(s) from "${res.source.name}" into "${res.target.name}".`,
                        confirmButtonColor: '#7c3aed'
                    });
                }
            } catch (err) {
                if (errEl) {
                    errEl.textContent = err.message || 'Merge failed';
                    errEl.classList.remove('hidden');
                }
            } finally {
                confirmBtn.disabled = false;
                confirmBtn.innerHTML = orig;
            }
        };

        modal.classList.remove('hidden');
    };

    const openHistoryCleanupModal = async () => {
        if (!isAdmin) return;
        const modal = document.getElementById('vm-history-modal');
        const listEl = document.getElementById('vm-history-list');
        const countEl = document.getElementById('vm-history-count');
        const searchEl = document.getElementById('vm-history-search');
        const statusEl = document.getElementById('vm-history-scan-status');
        const loadMoreBtn = document.getElementById('vm-history-load-more');
        const scanAllBtn = document.getElementById('vm-history-scan-all');
        const stopBtn = document.getElementById('vm-history-stop');
        if (!modal || !listEl) return;

        let isScanning = false;
        const selectedTargetByNorm = new Map();
        const linkingNorms = new Set();

        const stopBackgroundScan = () => {
            historyScanToken++;
            isScanning = false;
            updateScanControls();
        };

        const closeHist = () => {
            historyScanToken++;
            isScanning = false;
            modal.classList.add('hidden');
        };
        document.getElementById('vm-history-close').onclick = closeHist;
        document.getElementById('vm-history-done').onclick = closeHist;
        document.getElementById('vm-history-backdrop').onclick = closeHist;

        const updateScanControls = () => {
            if (statusEl) {
                const count = (allTxns || []).length;
                if (isScanning) {
                    statusEl.textContent = `Scanning older txns... (${count.toLocaleString('en-IN')} loaded)`;
                } else if (!allTxns) {
                    statusEl.textContent = 'Loading recent transactions...';
                } else if (historyHasMore) {
                    const dates = allTxns.map(t => t.date).filter(Boolean).sort();
                    const oldest = dates[0] || '';
                    statusEl.textContent = `Scanned ${count.toLocaleString('en-IN')} recent txns${oldest ? ` (back to ${oldest})` : ''}`;
                } else {
                    statusEl.textContent = `Full scan complete (${count.toLocaleString('en-IN')} txns)`;
                }
            }
            if (loadMoreBtn) loadMoreBtn.classList.toggle('hidden', isScanning || !historyHasMore);
            if (scanAllBtn) scanAllBtn.classList.toggle('hidden', isScanning || !historyHasMore);
            if (stopBtn) stopBtn.classList.toggle('hidden', !isScanning);
        };

        const renderHistoryList = (force = false) => {
            const groups = groupHistoricalUnlinkedSpellings(allTxns || []);
            const term = normalizeVillageName(searchEl ? searchEl.value : '');
            const filtered = term ? groups.filter(g => g.normalized.includes(term) || g.rawVariants.some(r => r.toLowerCase().includes(term))) : groups;

            if (countEl) countEl.textContent = `${groups.length} spelling group(s)`;

            // Avoid wiping the DOM mid-scan while the user is interacting with a dropdown or linking
            if (!force && document.activeElement && listEl.contains(document.activeElement)) {
                return;
            }

            const prevScrollTop = listEl.scrollTop;
            const masterOptions = getCachedVillages({ includeInactive: false });

            if (filtered.length === 0) {
                listEl.innerHTML = `<div class="py-8 text-center text-xs ${groups.length === 0 ? 'text-emerald-500' : 'text-slate-400'} font-semibold">${
                    groups.length === 0
                        ? (historyHasMore ? 'No unlinked spellings in scanned txns yet. Click "+ Load 2,000 Older" or "Scan Full History".' : 'All historical transactions with addresses are already linked to Village Master!')
                        : 'No matching historical village spellings found in scanned txns.'
                }</div>`;
                return;
            }

            listEl.innerHTML = filtered.map((g, i) => {
                const rememberedId = selectedTargetByNorm.get(g.normalized);
                const suggestedMatch = masterOptions.find(v => normalizeVillageName(v.name) === g.normalized);
                const activeSelectedId = rememberedId !== undefined ? rememberedId : (suggestedMatch ? suggestedMatch.id : '');
                const isLinking = linkingNorms.has(g.normalized);

                const optsHtml = '<option value="">-- Map to Existing Village --</option>' + masterOptions.map(v =>
                    `<option value="${escapeHtml(v.id)}" ${String(activeSelectedId) === String(v.id) ? 'selected' : ''}>${escapeHtml(v.name)}${v.district ? ` (${escapeHtml(v.district)})` : ''}</option>`
                ).join('');
                return `
                    <div class="p-3 rounded-xl border border-primary/15 bg-slate-50 dark:bg-slate-800/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3" data-norm="${escapeHtml(g.normalized)}">
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-sm font-bold text-slate-800 dark:text-white">${escapeHtml(g.displaySample)}</span>
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500/15 text-amber-600 dark:text-amber-400">${g.count} txns</span>
                            </div>
                            <div class="text-[11px] text-slate-400 mt-0.5 truncate">Raw spellings: ${escapeHtml(g.rawVariants.join(', '))}</div>
                        </div>
                        <div class="flex flex-wrap items-center gap-2 shrink-0">
                            <select class="vm-hist-select px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-primary/20 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 max-w-[180px]" data-idx="${i}">
                                ${optsHtml}
                            </select>
                            <button type="button" class="vm-hist-link-btn px-3 py-1.5 rounded-lg text-xs font-bold bg-primary text-white hover:bg-primary/90 disabled:opacity-60 transition-colors cursor-pointer" data-norm="${escapeHtml(g.normalized)}" ${isLinking ? 'disabled' : ''}>${isLinking ? 'Linking...' : 'Link'}</button>
                            <button type="button" class="vm-hist-create-btn px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer" data-norm="${escapeHtml(g.normalized)}" data-sample="${escapeHtml(g.displaySample)}" title="Create Master Village & Link" ${isLinking ? 'disabled' : ''}>New + Link</button>
                        </div>
                    </div>
                `;
            }).join('');

            listEl.scrollTop = prevScrollTop;
        };

        listEl.onchange = (e) => {
            const sel = e.target.closest('.vm-hist-select');
            if (!sel) return;
            const row = sel.closest('[data-norm]');
            if (row) {
                selectedTargetByNorm.set(row.dataset.norm, sel.value);
                sel.classList.remove('ring-2', 'ring-rose-500');
            }
        };

        listEl.onclick = async (e) => {
            const linkBtn = e.target.closest('.vm-hist-link-btn');
            if (linkBtn) {
                const row = linkBtn.closest('[data-norm]');
                const normKey = linkBtn.dataset.norm || row?.dataset.norm || '';
                const sel = row?.querySelector('.vm-hist-select');
                const targetVid = (sel ? sel.value : '') || selectedTargetByNorm.get(normKey) || '';
                if (!targetVid) {
                    if (sel) {
                        sel.classList.add('ring-2', 'ring-rose-500');
                        sel.focus();
                    }
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            icon: 'warning',
                            title: 'Select Village First',
                            text: 'Please choose a Master Village from "-- Map to Existing Village --" dropdown, or click "New + Link".',
                            confirmButtonColor: '#7c3aed'
                        });
                    } else {
                        alert('Please select a target Master Village first, or click "New + Link".');
                    }
                    return;
                }

                if (isScanning) stopBackgroundScan();

                const matchingTxns = (allTxns || []).filter(t => (!t.villageId || String(t.villageId).trim() === '') && normalizeVillageName(t.address) === normKey);
                if (!matchingTxns.length) {
                    renderHistoryList(true);
                    return;
                }

                linkingNorms.add(normKey);
                linkBtn.disabled = true;
                linkBtn.textContent = 'Linking...';

                try {
                    const res = await mapHistoricalTxnsToVillage(matchingTxns, targetVid);
                    matchingTxns.forEach(t => { t.villageId = res.target.id; t.address = res.target.name; });
                    selectedTargetByNorm.delete(normKey);
                    txnCountByVillageId.set(String(res.target.id), (txnCountByVillageId.get(String(res.target.id)) || 0) + res.updated);
                    recomputeTxnStats();
                    renderTable();
                    renderHistoryList(true);
                    loadLinkedVillageCounts().then(() => renderTable()).catch(() => {});

                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            toast: true,
                            position: 'top-end',
                            icon: 'success',
                            title: `Linked ${res.updated} transaction(s) to "${res.target.name}"`,
                            showConfirmButton: false,
                            timer: 2200
                        });
                    }
                } catch (err) {
                    console.error('[VillageMaster] Link failed:', err);
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({ icon: 'error', title: 'Link Failed', text: err?.message || 'Failed to link transactions.' });
                    } else {
                        alert(err?.message || 'Failed to link transactions.');
                    }
                } finally {
                    linkingNorms.delete(normKey);
                    linkBtn.disabled = false;
                    linkBtn.textContent = 'Link';
                }
                return;
            }

            const createBtn = e.target.closest('.vm-hist-create-btn');
            if (createBtn) {
                const normKey = createBtn.dataset.norm;
                const sample = createBtn.dataset.sample;
                if (isScanning) stopBackgroundScan();
                openVillageModal({
                    mode: 'add',
                    initialName: sample,
                    onSuccess: async (created) => {
                        if (!created) return;
                        const matchingTxns = (allTxns || []).filter(t => (!t.villageId || String(t.villageId).trim() === '') && normalizeVillageName(t.address) === normKey);
                        if (matchingTxns.length > 0) {
                            const res = await mapHistoricalTxnsToVillage(matchingTxns, created.id);
                            matchingTxns.forEach(t => { t.villageId = created.id; t.address = created.name; });
                            txnCountByVillageId.set(String(created.id), (txnCountByVillageId.get(String(created.id)) || 0) + res.updated);
                        }
                        recomputeTxnStats();
                        renderTable();
                        renderHistoryList(true);
                        loadLinkedVillageCounts().then(() => renderTable()).catch(() => {});
                    }
                });
            }
        };

        const runBatchChunks = async (chunkSize, maxBatches) => {
            const myToken = ++historyScanToken;
            isScanning = true;
            updateScanControls();
            try {
                for (let b = 0; b < maxBatches && historyHasMore; b++) {
                    if (myToken !== historyScanToken) return;
                    await fetchNextHistoryChunk(chunkSize);
                    if (myToken !== historyScanToken) return;
                    renderHistoryList(false);
                    updateScanControls();
                    // Yield to browser UI thread so modal stays responsive
                    await new Promise(r => setTimeout(r, 20));
                }
            } catch (err) {
                console.error('[VillageMaster] History chunk scan error:', err);
                if (statusEl) statusEl.textContent = `Scan paused: ${err?.message || 'Network error'}`;
            } finally {
                if (myToken === historyScanToken) {
                    isScanning = false;
                    renderHistoryList(false);
                    updateScanControls();
                }
            }
        };

        if (searchEl) searchEl.oninput = () => renderHistoryList(true);
        if (loadMoreBtn) loadMoreBtn.onclick = () => runBatchChunks(1000, 2);
        if (scanAllBtn) scanAllBtn.onclick = () => runBatchChunks(1500, 100);
        if (stopBtn) stopBtn.onclick = stopBackgroundScan;

        modal.classList.remove('hidden');
        if (!allTxns) {
            listEl.innerHTML = '<div class="py-8 text-center text-xs text-slate-400">Scanning latest 1,000 transactions...</div>';
            updateScanControls();
            await runBatchChunks(1000, 1);
        } else {
            renderHistoryList();
            updateScanControls();
        }
    };

    if (btnAdd) {
        btnAdd.onclick = () => {
            openVillageModal({
                mode: 'add',
                onSuccess: () => renderTable()
            });
        };
    }
    if (btnMerge) btnMerge.onclick = () => openMergeModal('');
    if (btnFixHistory) btnFixHistory.onclick = openHistoryCleanupModal;
    if (searchInput) searchInput.oninput = renderTable;
    if (statusFilter) statusFilter.onchange = renderTable;

    subscribeVillages(() => renderTable());

    try {
        await loadVillages(true);
        if (clearAutofilledSearch()) renderTable();
        else renderTable();
    } catch (err) {
        if (tableBody) {
            tableBody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center text-xs text-rose-500 font-semibold">Failed to load villages: ${escapeHtml(err?.message || 'Unknown error')}</td></tr>`;
        }
    }

    // Load server-side counts without downloading all 24k+ daily_transactions docs
    loadLinkedVillageCounts().then(() => renderTable()).catch(() => {});

    // Re-check for late Chrome autofill injection right after page load
    setTimeout(() => {
        if (clearAutofilledSearch()) renderTable();
    }, 300);
}

