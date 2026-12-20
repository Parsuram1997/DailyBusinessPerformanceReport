import { db } from './firebase-config.js';

import {
    collection,
    addDoc,
    getDocs,
    deleteDoc,
    doc,
    query,
    where,
    updateDoc,
    writeBatch,
    setDoc,
    getDoc,
    onSnapshot,
    orderBy,
    limit,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";

import {
    normalizeVillageName,
    formatVillageTitleCase,
    loadVillages,
    getCachedVillages,
    subscribeVillages,
    openVillageModal,
    initVillageMasterSettings,
    escapeHtml as escapeVillageHtml
} from './village-master.js?v=308';

import {
    fetchMabAccounts,
    fetchMabBalancesForDate,
    upsertMabDailyBalance
} from './mab-db.js?v=241';

import {
    BANK_CATALOG,
    findBankMeta,
    renderBankLogoHtml,
    escapeHtml as escapeMabHtml
} from './mab-banks.js?v=248';

// Global Dashboard State for Real-Time listeners and Charts
window.db = db;
window.collection = collection;
window.getDocs = getDocs;
window.deleteDoc = deleteDoc;
window.doc = doc;
window.query = query;
window.where = where;
window.setDoc = setDoc;
window.getDoc = getDoc;
window.writeBatch = writeBatch;

let dashboardUnsubscribe = null;
let incomeExpenseChart = null;
let profitGrowthChart = null;
let incomeGrowthChart = null;
let expenseGrowthChart = null;
let monthlyComparisonChart = null;

// Global App Settings Listener
let globalSettingsUnsubscribe = null;

// Global Entries Real-Time Cache
window._entriesCache = window._entriesCache || [];
let entriesCacheUnsubscribe = null;
let _resolveEntriesFirstLoad = null;
window._entriesFirstLoadPromise = new Promise(r => { _resolveEntriesFirstLoad = r; });
window._startGlobalEntriesListener = function() {
    if (!db || entriesCacheUnsubscribe) return;
    const entriesRef = collection(db, "entries");
    entriesCacheUnsubscribe = onSnapshot(entriesRef, (snapshot) => {
        window._entriesCache = snapshot.docs.map(doc => ({ ...doc.data(), firebaseId: doc.id }));
        console.log(`[Cache] Real-time updated _entriesCache with ${window._entriesCache.length} entries`);
        if (_resolveEntriesFirstLoad) {
            _resolveEntriesFirstLoad(window._entriesCache);
            _resolveEntriesFirstLoad = null;
        }
        window.dispatchEvent(new Event('entriesCacheUpdated'));
    }, (error) => {
        console.error("[Cache] Failed to listen to entries:", error);
        if (_resolveEntriesFirstLoad) {
            _resolveEntriesFirstLoad([]);
            _resolveEntriesFirstLoad = null;
        }
    });
};
window._startGlobalEntriesListener();

// â”€â”€â”€ Active Session Tracking â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Registers this device in Firestore 'active_sessions' and sends heartbeats
// every 30s. The Settings page reads this collection in real-time to display
// how many devices are currently logged in.
(function startSessionTracking() {
    // Use window.authGet (localStorage-backed) so PWA restarts don't break session
    const isLoggedIn = (window.authGet && window.authGet('isLoggedIn') === 'true')
        || sessionStorage.getItem('isLoggedIn') === 'true';
    if (!isLoggedIn) return;



    const username = (window.authGet && window.authGet('username')) || sessionStorage.getItem('username') || 'Unknown';
    const role = (window.authGet && window.authGet('userRole')) || sessionStorage.getItem('userRole') || 'user';
    const ua = navigator.userAgent;

    // â”€â”€ Stable Device ID â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Use a STABLE device ID stored in localStorage so:
    //   1. The same device shows as one session across page navigations
    //   2. PWA restarts don't create a ghost session that immediately looks "revoked"
    // A fresh random ID is ONLY generated if none exists yet.
    let deviceId = localStorage.getItem('auth_deviceId');
    if (!deviceId) {
        const rand = (typeof crypto !== 'undefined' && crypto.randomUUID)
            ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
            : Math.random().toString(36).slice(2, 14);
        deviceId = 'dev_' + rand;
        localStorage.setItem('auth_deviceId', deviceId);
    }
    // Keep sessionStorage in sync for any legacy code that reads it
    sessionStorage.setItem('deviceId', deviceId);

    // Short unique tag (last 4 chars) for display
    const shortTag = deviceId.slice(-4).toUpperCase();

    // Ensure a stable sessionId and loginTimeMs exist for this login session
    let sessionId = (window.authGet && window.authGet('sessionId')) || '';
    if (!sessionId) {
        sessionId = 'sess_' + Date.now() + '_' + shortTag;
        if (window.authSet) window.authSet('sessionId', sessionId);
        else sessionStorage.setItem('sessionId', sessionId);
    }
    let loginTimeMs = Number((window.authGet && window.authGet('loginTimeMs')) || 0);
    if (!loginTimeMs) {
        loginTimeMs = Date.now();
        if (window.authSet) window.authSet('loginTimeMs', String(loginTimeMs));
        else sessionStorage.setItem('loginTimeMs', String(loginTimeMs));
    }

    // Fetch approximate location from IP (no permission needed)
    async function fetchLocation() {
        try {
            const res = await fetch('https://get.geojs.io/v1/ip/geo.json');
            if (res.ok) {
                const data = await res.json();
                if (data.city) return `${data.city}, ${data.region}`;
            }
        } catch (e) { /* silent fail */ }
        return '';
    }

    let sessionLocation = '';

    async function writeHeartbeat() {
        if (!db) { console.warn('[Session] Firestore db not ready'); return; }
        const email = (window.authGet && window.authGet('userEmail')) || '';
        const photoURL = (window.authGet && window.authGet('userPhoto')) || '';
        try {
            const nowMs = Date.now();
            const currentPage = window.location.pathname.split('/').pop() || 'index.html';
            await setDoc(doc(db, 'active_sessions', deviceId), {
                deviceId,
                sessionId,
                shortTag,
                username,
                email,
                photoURL,
                role,
                userAgent: ua,
                screenResolution: `${screen.width}x${screen.height}`,
                windowSize: `${window.innerWidth}x${window.innerHeight}`,
                location: sessionLocation,
                loginTimeMs,
                status: 'online',
                lastSeen: serverTimestamp(),
                lastSeenMs: nowMs,
                page: currentPage
            });
            await setDoc(doc(db, 'session_logs', sessionId), {
                sessionId,
                deviceId,
                shortTag,
                username,
                email,
                role,
                userAgent: ua,
                screenResolution: `${screen.width}x${screen.height}`,
                windowSize: `${window.innerWidth}x${window.innerHeight}`,
                location: sessionLocation,
                loginTimeMs,
                status: 'online',
                lastSeen: serverTimestamp(),
                lastSeenMs: nowMs,
                logoutTimeMs: null,
                page: currentPage
            }, { merge: true });
            console.log('[Session] Heartbeat written for', deviceId);

            // Also keep user profile in Firestore 'users' collection
            if (email) {
                const cleanKey = email.toLowerCase().trim().replace(/[.#$[\]]/g, '_');
                await setDoc(doc(db, 'users', cleanKey), {
                    email,
                    displayName: username,
                    photoURL,
                    role,
                    lastSeen: serverTimestamp(),
                    lastSeenMs: Date.now(),
                    lastPage: window.location.pathname.split('/').pop() || 'dashboard-code.html',
                    userAgent: ua
                }, { merge: true });
            }
        } catch (e) {
            console.error('[Session] Firestore write failed:', e.code, e.message);
        }
    }

    // â”€â”€â”€ Real-time Revoke Listener â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Watches this device's session doc. If admin deletes it (revokes),
    // this device is immediately logged out.
    //
    // FIX: sessionWritten flag + double-check delay prevents false revoke on:
    //   - Page navigation (stable deviceId means no race condition now)
    //   - PWA minimize/restore (visibilitychange handles cleanup, not beforeunload)
    function startRevokeListener() {
        if (!db) return;
        let sessionWritten = false; // becomes true after first heartbeat confirmed
        const sessionDocRef = doc(db, 'active_sessions', deviceId);
        onSnapshot(sessionDocRef, (docSnap) => {
            if (docSnap.exists()) {
                // Document exists â€” mark that our session is live
                sessionWritten = true;
            } else if (sessionWritten) {
                // Document was deleted after being confirmed live.
                // Double-check after 1.5s to avoid race conditions (e.g. write in flight)
                console.warn('[Session] Doc gone, verifying in 1.5s...');
                setTimeout(async () => {
                    try {
                        const freshSnap = await getDoc(doc(db, 'active_sessions', deviceId));
                        if (freshSnap.exists()) {
                            console.log('[Session] False alarm â€” doc came back.');
                            return; // back online, not a real revoke
                        }
                    } catch (_) {}

                    // Confirmed gone â†’ admin revoked us
                    console.warn('[Session] Session revoked by admin. Logging out...');
                    try {
                        await setDoc(doc(db, 'session_logs', sessionId), {
                            status: 'revoked',
                            logoutTimeMs: Date.now(),
                            logoutReason: 'admin_revoked'
                        }, { merge: true });
                    } catch (_) {}
                    if (window.authRemove) {
                        window.authRemove('isLoggedIn');
                        window.authRemove('userRole');
                        window.authRemove('username');
                        window.authRemove('loginTimeMs');
                        window.authRemove('sessionId');
                    } else {
                        sessionStorage.removeItem('isLoggedIn');
                        sessionStorage.removeItem('userRole');
                        sessionStorage.removeItem('username');
                    }
                    sessionStorage.removeItem('deviceId');
                    // Keep auth_deviceId in localStorage so next login reuses it

                    // Show revoke overlay then redirect
                    const overlay = document.createElement('div');
                    overlay.style.cssText = `
                        position:fixed;inset:0;z-index:9999999;
                        background:linear-gradient(135deg,#e11d48,#9f1239);
                        display:flex;flex-direction:column;
                        align-items:center;justify-content:center;
                        animation:fadeInOverlay 0.3s ease forwards;
                    `;
                    overlay.innerHTML = `
                        <style>@keyframes fadeInOverlay{from{opacity:0}to{opacity:1}}</style>
                        <span class="material-symbols-outlined" style="font-size:56px;color:#fff;margin-bottom:16px;">no_accounts</span>
                        <h2 style="color:#fff;font-size:20px;font-weight:800;margin:0 0 8px;font-family:Inter,sans-serif;">Session Revoked</h2>
                        <p style="color:rgba(255,255,255,0.7);font-size:13px;font-family:Inter,sans-serif;margin:0;">Your session was ended by an administrator.</p>
                    `;
                    document.body.appendChild(overlay);

                    setTimeout(() => {
                        window.location.replace('index.html');
                    }, 2000);
                }, 1500);
            }
            // else: doc doesn't exist yet and hasn't been written â€” normal on fresh load, ignore
        }, (err) => {
            console.error('[Session] Revoke listener error:', err);
        });
    }

    // Delay first write by 1.5s to let Firebase fully initialize
    // Also await location fetch so it's included from the very first heartbeat
    setTimeout(async () => {
        sessionLocation = await fetchLocation();
        writeHeartbeat();
        startRevokeListener();
        const heartbeatInterval = setInterval(writeHeartbeat, 30000);

        // â”€â”€ PWA-safe cleanup â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
        // DO NOT use beforeunload to delete the Firestore session doc on mobile PWA.
        // On iOS/Android, the app is suspended (not unloaded) when the user switches
        // apps â€” beforeunload fires prematurely, deleting the session doc, which then
        // apps — beforeunload fires prematurely, deleting the session doc, which then
        // triggers the revoke listener on the next page load ("Session Revoked" bug).
        //
        // Instead: use visibilitychange. When app returns to foreground, we re-write
        // the heartbeat. Session cleanup is handled by Firestore TTL rules or by the
        // admin via the Settings page.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                // App came back to foreground — refresh heartbeat
                writeHeartbeat();
            }
        });

        window._markSessionLoggedOut = async function(reason = 'logout') {
            if (!db) return;
            const nowMs = Date.now();
            try {
                await setDoc(doc(db, 'session_logs', sessionId), {
                    status: reason === 'revoked' ? 'revoked' : 'logged_out',
                    logoutTimeMs: nowMs,
                    logoutReason: reason,
                    lastSeenMs: nowMs
                }, { merge: true });
            } catch (_) {}
            try {
                await deleteDoc(doc(db, 'active_sessions', deviceId));
            } catch (_) {}
        };

        // Only clean up on explicit browser tab close (not PWA minimize)
        // pagehide with persisted=false means the page is truly being destroyed
        window.addEventListener('pagehide', (e) => {
            clearInterval(heartbeatInterval);
            // Only delete session if page is NOT being put in bfcache
            // and this is a real tab close (not PWA minimize/background)
            if (!e.persisted) {
                try {
                    setDoc(doc(db, 'session_logs', sessionId), {
                        status: 'closed',
                        logoutTimeMs: Date.now(),
                        logoutReason: 'tab_closed'
                    }, { merge: true }).catch(() => {});
                } catch (_) {}
                try { deleteDoc(doc(db, 'active_sessions', deviceId)).catch(() => {}); } catch (_) {}
            }
        });
    }, 1500);
})();



/**
 * Returns an array of strings representing the input date in various formats used across the app.
 * This is used for Firestore 'in' queries to ensure legacy records are retrieved.
 */
function getPossibleDateFormats(dateStr) {
    if (!dateStr || dateStr === 'Invalid Date') return [];

    try {
        let d;
        if (dateStr.includes('-')) {
            const parts = dateStr.split('-');
            if (parts.length === 3) {
                // Handle YYYY-MM-DD
                d = new Date(parts[0], parts[1] - 1, parts[2]);
            } else {
                d = new Date(dateStr);
            }
        } else {
            d = new Date(dateStr);
        }

        if (isNaN(d.getTime())) return [dateStr];

        const formats = new Set();
        formats.add(dateStr);

        // YYYY-MM-DD
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        formats.add(`${y}-${m}-${day}`);

        // US Format: "May 7, 2026"
        formats.add(d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }));

        // GB Format with dashes: "7-May-2026"
        const gbShort = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).replace(/ /g, '-');
        formats.add(gbShort);

        // GB Format with 2-digit day: "07-May-2026"
        const gbTwo = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-');
        formats.add(gbTwo);

        // Standard locales
        formats.add(d.toLocaleDateString('en-GB')); // DD/MM/YYYY
        formats.add(d.toLocaleDateString('en-IN')); // DD/MM/YYYY
        formats.add(d.toLocaleDateString('en-US')); // MM/DD/YYYY

        return Array.from(formats);
    } catch (e) {
        console.warn("Date formatting error:", e);
        return [dateStr];
    }
}

const getTxnTypeColorClass = (type) => {
    switch(type) {
        // Core Services
        case 'AEPS': return 'bg-fuchsia-100 text-fuchsia-700 dark:bg-fuchsia-500/10 border border-fuchsia-200 dark:border-fuchsia-500/20';
        case 'MATM': return 'bg-cyan-100 text-cyan-700 dark:bg-cyan-500/10 border border-cyan-200 dark:border-cyan-500/20';
        case 'DEPOSIT': return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/20';
        case 'AADHAAR_DEPOSIT': return 'bg-teal-100 text-teal-700 dark:bg-teal-500/10 border border-teal-200 dark:border-teal-500/20';
        case 'AADHAAR_PAY': return 'bg-purple-100 text-purple-700 dark:bg-purple-500/10 border border-purple-200 dark:border-purple-500/20';
        case 'WITHDRAWAL': return 'bg-rose-100 text-rose-700 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/20';
        case 'QR_WITHDRAWAL': return 'bg-red-100 text-red-700 dark:bg-red-500/10 border border-red-200 dark:border-red-500/20';
        
        // Cash Operations
        case 'CASH_WITHDRAWAL': return 'bg-orange-100 text-orange-700 dark:bg-orange-500/10 border border-orange-200 dark:border-orange-500/20 shadow-sm';
        case 'CASH_DEPOSIT': return 'bg-sky-100 text-sky-700 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-500/20 shadow-sm';
        
        // Income & Expenses
        case 'DAILY_EXPENSE': return 'bg-stone-100 text-stone-700 dark:bg-stone-500/10 border border-stone-200 dark:border-stone-500/20';
        case 'OTHER_INCOME': return 'bg-lime-100 text-lime-700 dark:bg-lime-500/10 border border-lime-200 dark:border-lime-500/20';
        case 'ONLINE_WORK': return 'bg-zinc-100 text-zinc-700 dark:bg-zinc-500/10 border border-zinc-200 dark:border-zinc-500/20';
        
        // Stationery & Services
        case 'PHOTOCOPY': return 'bg-slate-100 text-slate-700 dark:bg-slate-500/10 border border-slate-200 dark:border-slate-500/20';
        case 'PRINTOUT': return 'bg-gray-100 text-gray-700 dark:bg-gray-500/10 border border-gray-200 dark:border-gray-500/20';
        case 'PASSPORT': return 'bg-neutral-100 text-neutral-700 dark:bg-neutral-500/10 border border-neutral-200 dark:border-neutral-500/20';
        case 'LAMINATION': return 'bg-yellow-100 text-yellow-700 dark:bg-yellow-500/10 border border-yellow-200 dark:border-yellow-500/20';
        
        // Agency & Commissions
        case 'CSP_COMMISSION': return 'bg-green-100 text-green-700 dark:bg-green-500/10 border border-green-200 dark:border-green-500/20';
        case 'CSP_SUBSCRIPTION': return 'bg-pink-100 text-pink-700 dark:bg-pink-500/10 border border-pink-200 dark:border-pink-500/20';
        case 'OPEN_ACCOUNT': return 'bg-cyan-100 text-cyan-800 dark:bg-cyan-500/10 border border-cyan-200 dark:border-cyan-500/20';
        
        // Recharges & Bills
        case 'JIO_TOPUP': return 'bg-blue-100 text-blue-700 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20';
        case 'JIO_RECHARGE': return 'bg-blue-200 text-blue-800 dark:bg-blue-600/10 border border-blue-300 dark:border-blue-600/20';
        case 'DISHTV_RECHARGE':
        case 'MOBILE_RECHARGE':
        case 'LOAN_REPAYMENT': return 'bg-sky-200 text-sky-800 dark:bg-sky-600/10 border border-sky-300 dark:border-sky-600/20';
        case 'ELECTRICITY_BILL': return 'bg-yellow-200 text-yellow-800 dark:bg-yellow-600/10 border border-yellow-300 dark:border-yellow-600/20';
        case 'PAN_CARD': return 'bg-amber-100 text-amber-700 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20';
        case 'GOLD_SIP': return 'bg-amber-200 text-amber-800 dark:bg-amber-600/10 border border-amber-300 dark:border-amber-600/20';
        
        // Free & Damages
        case 'FREE_DEPOSIT': return 'bg-emerald-50 text-emerald-600 dark:bg-emerald-400/10 border border-emerald-100 dark:border-emerald-400/20';
        case 'FREE_WITHDRAWAL': return 'bg-rose-50 text-rose-600 dark:bg-rose-400/10 border border-rose-100 dark:border-rose-400/20';
        case 'DAMAGED_CURRENCY': return 'bg-red-200 text-red-800 dark:bg-red-600/10 border border-red-300 dark:border-red-600/20';
        case 'DAMAGED_RECOVERY': return 'bg-emerald-200 text-emerald-800 dark:bg-emerald-600/10 border border-emerald-300 dark:border-emerald-600/20';
        
        // Money Flows
        case 'CUST_MONEY_IN': return 'bg-teal-200 text-teal-800 dark:bg-teal-600/10 border border-teal-300 dark:border-teal-600/20';
        case 'CUST_MONEY_OUT': return 'bg-rose-200 text-rose-800 dark:bg-rose-600/10 border border-rose-300 dark:border-rose-600/20';
        
        // Credit Ledger
        case 'CREDIT_GIVEN': return 'bg-orange-200 text-orange-800 dark:bg-orange-600/10 border border-orange-300 dark:border-orange-600/20';
        case 'CREDIT_RECEIVED': return 'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/20';
        
        // Backend & Settlement
        case 'SETTLEMENT': return 'bg-violet-100 text-violet-700 dark:bg-violet-500/10 border border-violet-200 dark:border-violet-500/20';
        case 'PENDING_ADD': return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-400/10 border border-emerald-200 dark:border-emerald-400/20 shadow-inner';
        case 'PENDING_REMOVE': return 'bg-rose-50 text-rose-700 dark:bg-rose-400/10 border border-rose-200 dark:border-rose-400/20 shadow-inner';
        case 'ADD_CAPITAL': return 'bg-green-200 text-green-800 dark:bg-green-600/10 border border-green-300 dark:border-green-600/20';
        case 'SHARE_WITHDRAWN': return 'bg-orange-300 text-orange-900 dark:bg-orange-600/10 border border-orange-400 dark:border-orange-600/20';
        case 'ONLINE_EXCHANGE': return 'bg-purple-200 text-purple-800 dark:bg-purple-600/10 border border-purple-300 dark:border-purple-600/20';
        case 'CSP_WALLET_LOAD': return 'bg-teal-200 text-teal-800 dark:bg-teal-600/10 border border-teal-300 dark:border-teal-600/20';
        case 'ADMIN_DEPOSIT': return 'bg-cyan-200 text-cyan-800 dark:bg-cyan-600/10 border border-cyan-300 dark:border-cyan-600/20';
        case 'ADMIN_WITHDRAWAL': return 'bg-rose-300 text-rose-900 dark:bg-rose-600/10 border border-rose-400 dark:border-rose-600/20';
        case 'EMI_COLLECTION': return 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30';
        case 'INTEREST_INCOME': return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30';
        case 'PROCESSING_FEE': return 'bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 border border-cyan-200 dark:border-cyan-500/30';
        case 'EMI_DISBURSEMENT': return 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30';
        case 'EMI_REVERSAL': return 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30';
        
        default:
            if (type.includes('RECHARGE') || type.includes('TOPUP')) return 'bg-blue-100 text-blue-700 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20';
            if (['PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(type)) return 'bg-slate-100 text-slate-700 dark:bg-slate-500/10 border border-slate-200 dark:border-slate-500/20';
            return 'bg-primary/10 text-primary border border-primary/20 dark:border-primary/30';
    }
};

function initGlobalSettings() {

    if (!db || globalSettingsUnsubscribe) return;
    const settingsRef = doc(db, "app_settings", "global");
    globalSettingsUnsubscribe = onSnapshot(settingsRef, (docSnap) => {
        if (docSnap.exists()) {
            const data = docSnap.data();
            let changed = false;

            const checkAndSet = (key, val) => {
                if (val !== undefined && localStorage.getItem(key) !== String(val)) {
                    localStorage.setItem(key, val);
                    changed = true;
                }
            };

            checkAndSet('dtxn_showSummary', data.dtxn_showSummary);
            checkAndSet('dtxn_showBalancesGrid', data.dtxn_showBalancesGrid);
            checkAndSet('dtxn_showBalance', data.dtxn_showBalance);
            checkAndSet('dtxn_showDelete', data.dtxn_showDelete);
            checkAndSet('dtxn_showCharges', data.dtxn_showCharges);
            checkAndSet('biz_accent_auto_daily', data.biz_accent_auto_daily !== undefined ? String(data.biz_accent_auto_daily) : 'true');
            if (localStorage.getItem('biz_accent_auto_daily') !== 'false') {
                const dailySeven = ['#f59e0b', '#3b82f6', '#f43f5e', '#10b981', '#06b6d4', '#7f13ec', '#ec4899'];
                const todayHex = dailySeven[new Date().getDay()] || '#3b82f6';
                if (localStorage.getItem('biz_accent_color') !== todayHex) {
                    localStorage.setItem('biz_accent_color', todayHex);
                    changed = true;
                }
            } else {
                checkAndSet('biz_accent_color', data.biz_accent_color);
            }
            checkAndSet('security_pin_enabled_add_entry', data.security_pin_enabled_add_entry !== undefined ? data.security_pin_enabled_add_entry : data.security_pin_enabled);
            checkAndSet('security_pin_enabled_daily_txn', data.security_pin_enabled_daily_txn !== undefined ? data.security_pin_enabled_daily_txn : data.security_pin_enabled);
            checkAndSet('security_pin_enabled_settings', data.security_pin_enabled_settings !== undefined ? data.security_pin_enabled_settings : data.security_pin_enabled);
            checkAndSet('CREDIT_LEDGER_SHOW_ACTIONS', data.CREDIT_LEDGER_SHOW_ACTIONS);
            checkAndSet('DEPOSIT_SHOW_ACTIONS', data.DEPOSIT_SHOW_ACTIONS);
            checkAndSet('dtxn_openInNewTab', data.dtxn_openInNewTab);
            checkAndSet('HIDE_PUBLIC_DAILY_TXN', data.HIDE_PUBLIC_DAILY_TXN);
            checkAndSet('validate_cash_diff', data.validate_cash_diff);
            checkAndSet('validate_online_diff', data.validate_online_diff);
            checkAndSet('validate_csp_diff', data.validate_csp_diff);
            checkAndSet('validate_txns_checked', data.validate_txns_checked);
            checkAndSet('validate_cash_diff_limit', data.validate_cash_diff_limit);
            checkAndSet('validate_online_diff_limit', data.validate_online_diff_limit);
            checkAndSet('validate_csp_diff_limit', data.validate_csp_diff_limit);
            checkAndSet('gold_sip_enabled', data.gold_sip_enabled !== undefined ? String(data.gold_sip_enabled) : 'true');
            checkAndSet('gold_sip_amount', data.gold_sip_amount !== undefined ? String(data.gold_sip_amount) : '206');
            checkAndSet('gold_sip_account', data.gold_sip_account !== undefined ? String(data.gold_sip_account) : 'online(shop)');
            checkAndSet('daily_record_auto_lock_enabled', data.daily_record_auto_lock_enabled !== undefined ? String(data.daily_record_auto_lock_enabled) : 'true');
            checkAndSet('daily_record_unlock_mode', data.daily_record_unlock_mode !== undefined ? String(data.daily_record_unlock_mode) : 'LOCKED');
            checkAndSet('daily_record_unlocked_date', data.daily_record_unlocked_date !== undefined ? String(data.daily_record_unlocked_date) : '');
            checkAndSet('daily_record_unlocked_by', data.daily_record_unlocked_by !== undefined ? String(data.daily_record_unlocked_by) : '');
            checkAndSet('partner_wa_enabled', data.partner_wa_enabled !== undefined ? String(data.partner_wa_enabled) : 'true');
            checkAndSet('partner_wa_campaign', data.partner_wa_campaign !== undefined ? String(data.partner_wa_campaign) : '');
            checkAndSet('partner_wa_api_key', data.partner_wa_api_key !== undefined ? String(data.partner_wa_api_key) : '');
            if (Array.isArray(data.partner_wa_partners)) {
                checkAndSet('partner_wa_partners', JSON.stringify(data.partner_wa_partners));
            }
            checkAndSet('biz_sidebar_mode', data.sidebar_mode);
            if (data.sidebar_mode && typeof window.applySidebarMode === 'function') {
                window.applySidebarMode(data.sidebar_mode);
            }

            // User-specific access controls
            checkAndSet('user_pin_add_entry', data.user_pin_add_entry);
            checkAndSet('user_pin_daily_txn', data.user_pin_daily_txn);
            checkAndSet('user_dtxn_showSummary', data.user_dtxn_showSummary);
            checkAndSet('user_validate_cash_diff', data.user_validate_cash_diff);
            checkAndSet('user_validate_online_diff', data.user_validate_online_diff);
            checkAndSet('user_validate_csp_diff', data.user_validate_csp_diff);
            checkAndSet('user_validate_txns_checked', data.user_validate_txns_checked);

            checkAndSet('user_dtxn_showBalancesGrid', data.user_dtxn_showBalancesGrid);
            checkAndSet('user_dtxn_showBalance', data.user_dtxn_showBalance);
            checkAndSet('user_dtxn_showBalanceDiff', data.user_dtxn_showBalanceDiff);
            checkAndSet('user_dtxn_showDelete', data.user_dtxn_showDelete);
            checkAndSet('user_dtxn_showCharges', data.user_dtxn_showCharges);
            checkAndSet('user_CREDIT_LEDGER_SHOW_ACTIONS', data.user_CREDIT_LEDGER_SHOW_ACTIONS);
            checkAndSet('user_DEPOSIT_SHOW_ACTIONS', data.user_DEPOSIT_SHOW_ACTIONS);
            checkAndSet('user_dtxn_openInNewTab', data.user_dtxn_openInNewTab);

            if (changed) {
                window.dispatchEvent(new Event('appSettingsUpdated'));
            }
        }
    });
}
window.saveAppSettings = async function (settings) {
    if (!db) return null;
    try {
        await setDoc(doc(db, "app_settings", "global"), settings, { merge: true });
        return { message: "Settings saved" };
    } catch (e) {
        console.error("Error saving app settings: ", e);
        return null;
    }
};

// Call right away to keep localStorage synced
initGlobalSettings();

// Global helper: Daily Record 10:00 PM Auto-Lock evaluator (with Admin App Settings override)
window.getDailyRecordLockState = function (dateVal) {
    const now = new Date();
    const todayISO = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    let isoDate = todayISO;
    if (dateVal) {
        const str = String(dateVal).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
            isoDate = str;
        } else {
            const parsed = new Date(str);
            if (!isNaN(parsed.getTime())) {
                isoDate = `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
            }
        }
    }
    const [yr, mo, dy] = isoDate.split('-').map(n => parseInt(n, 10));
    const cutoff = new Date(yr, mo - 1, dy, 22, 0, 0, 0); // 10:00 PM local time of record date
    const isPastCutoff = now.getTime() >= cutoff.getTime();
    const isToday = isoDate === todayISO;

    const autoLockEnabled = localStorage.getItem('daily_record_auto_lock_enabled') !== 'false';
    const unlockMode = localStorage.getItem('daily_record_unlock_mode') || 'LOCKED';
    const unlockedDate = localStorage.getItem('daily_record_unlocked_date') || '';

    if (!autoLockEnabled) {
        return {
            locked: false,
            mode: 'DISABLED',
            date: isoDate,
            isPastCutoff,
            isToday,
            title: 'Auto-Lock Disabled',
            message: '10:00 PM auto-lock is currently disabled in App Settings — all dates are editable.'
        };
    }

    if (!isPastCutoff) {
        return {
            locked: false,
            mode: 'OPEN_BEFORE_CUTOFF',
            date: isoDate,
            isPastCutoff: false,
            isToday,
            title: 'Active Entry Window',
            message: `Editable until 10:00 PM — the record for ${isoDate} will automatically lock at 10:00 PM.`
        };
    }

    const isUnlockedByAdmin = unlockMode === 'UNLOCK_ALL' || (unlockMode === 'UNLOCK_DATE' && unlockedDate === isoDate);
    if (isUnlockedByAdmin) {
        return {
            locked: false,
            mode: 'ADMIN_UNLOCKED',
            date: isoDate,
            isPastCutoff: true,
            isToday,
            unlockMode,
            unlockedDate,
            title: 'Unlocked by Admin',
            message: unlockMode === 'UNLOCK_ALL'
                ? `Unlocked by Admin (All Dates Override). Please lock records back in App Settings after editing.`
                : `The record for ${isoDate} is temporarily unlocked by Admin. Please lock it back in App Settings after editing.`
        };
    }

    return {
        locked: true,
        mode: 'AUTO_LOCKED',
        date: isoDate,
        isPastCutoff: true,
        isToday,
        title: isToday ? 'Daily Record Auto-Locked (10:00 PM Cutoff)' : `Record Locked (${isoDate} · 10:00 PM Cutoff)`,
        message: isToday
            ? `Today's record (${isoDate}) automatically locked after 10:00 PM and can no longer be edited. Unlock from Admin → App Settings.`
            : `The record for ${isoDate} is locked after the 10:00 PM cutoff and cannot be edited. Unlock from Admin → App Settings.`
    };
};

// Default Business Partners for Daily Entry WhatsApp Summary
window.DEFAULT_DAILY_REPORT_PARTNERS = [
    { name: 'Parsuram Naik', mobile: '8766910435' },
    { name: 'Ramesh Kumar Dalai', mobile: '7008422103' }
];

window.getDailyReportPartners = function () {
    try {
        const raw = localStorage.getItem('partner_wa_partners');
        if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr) && arr.length > 0) {
                return arr.map((p, idx) => ({
                    name: String(p?.name || window.DEFAULT_DAILY_REPORT_PARTNERS[idx]?.name || `Partner ${idx + 1}`).trim(),
                    mobile: String(p?.mobile || '').replace(/\D/g, '').slice(-10)
                })).filter(p => p.mobile.length === 10);
            }
        }
    } catch {}
    return [...window.DEFAULT_DAILY_REPORT_PARTNERS];
};

/**
 * Triggers AiSensy WhatsApp API Campaign for both Business Partners after Daily Record Save/Update.
 * Template parameters:
 *   {{1}} Partner Name
 *   {{2}} Entry Date (DD-MM-YYYY)
 *   {{3}} Manual Income (without Rs.)
 *   {{4}} System Income (without Rs.)
 *   {{5}} Income Difference (signed with Rs., e.g. +Rs.50 / -Rs.50 / Rs.0)
 *   {{6}} Today Expense (without Rs.)
 *   {{7}} Today Net Profit (without Rs.)
 *   {{8}} Total Number of Transactions
 */
window.sendDailyPartnerWhatsAppReport = async function (summary = {}, overrideConfig = null) {
    try {
        const isTest = Boolean(overrideConfig && overrideConfig.isTest);
        const enabled = overrideConfig?.enabled !== undefined
            ? Boolean(overrideConfig.enabled)
            : (localStorage.getItem('partner_wa_enabled') !== 'false');

        if (!isTest && !enabled) {
            return { sentCount: 0, skipped: true, reason: 'Partner WhatsApp notification is disabled in App Settings.' };
        }

        const campaignName = String(
            overrideConfig?.campaignName !== undefined
                ? overrideConfig.campaignName
                : (localStorage.getItem('partner_wa_campaign') || '')
        ).trim();

        let apiKey = String(
            overrideConfig?.apiKey !== undefined
                ? overrideConfig.apiKey
                : (localStorage.getItem('partner_wa_api_key') || '')
        ).trim();

        // Fallback cleanly to AiSensy API Key already saved in Manage EMI -> Settings
        if (!apiKey && db) {
            try {
                const emiSnap = await getDoc(doc(db, 'emi_finance_settings', 'config'));
                if (emiSnap.exists()) {
                    apiKey = String(emiSnap.data()?.aisensyApiKey || '').trim();
                }
            } catch {}
        }

        if (!campaignName || !apiKey) {
            return {
                sentCount: 0,
                skipped: !isTest,
                error: !campaignName
                    ? 'Partner WhatsApp Campaign Name not set in App Settings.'
                    : 'Missing AiSensy API Key (set in App Settings or EMI Settings).'
            };
        }

        const partners = Array.isArray(overrideConfig?.partners) && overrideConfig.partners.length > 0
            ? overrideConfig.partners
            : window.getDailyReportPartners();

        if (!partners || partners.length === 0) {
            return { sentCount: 0, skipped: false, error: 'No valid 10-digit partner mobile numbers configured.' };
        }

        const rawDate = String(summary.date || '').trim();
        let formattedDate = rawDate;
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
            const [y, m, d] = rawDate.split('-');
            formattedDate = `${d}-${m}-${y}`;
        } else {
            const now = new Date();
            formattedDate = `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${now.getFullYear()}`;
        }

        const fmtAmt = (val) => {
            const num = Math.round(Number(val) || 0);
            return num < 0
                ? `-${Math.abs(num).toLocaleString('en-IN')}`
                : num.toLocaleString('en-IN');
        };
        const fmtDiffRs = (val) => {
            const num = Math.round(Number(val) || 0);
            if (num > 0) return `+Rs.${num.toLocaleString('en-IN')}`;
            if (num < 0) return `-Rs.${Math.abs(num).toLocaleString('en-IN')}`;
            return 'Rs.0';
        };
        const manualVal = summary.manualIncome !== undefined ? summary.manualIncome : summary.income;
        const sysVal = summary.systemIncome ?? 0;
        const diffVal = summary.incomeDiff !== undefined ? summary.incomeDiff : (Number(manualVal || 0) - Number(sysVal || 0));

        const manualIncStr = fmtAmt(manualVal);
        const sysIncStr = fmtAmt(sysVal);
        const diffStr = fmtDiffRs(diffVal);
        const expStr = fmtAmt(summary.expense);
        const profStr = fmtAmt(summary.profit);
        const txnCountStr = String(Math.max(0, Math.round(Number(summary.totalTxns) || 0)));

        let targetUrl = 'https://backend.aisensy.com/campaign/t1/api/v2';
        if (typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname)) {
            try {
                const h = await fetch('/api/emi/health', { method: 'GET' });
                if (h.ok) targetUrl = '/api/aisensy/send-campaign';
            } catch {}
        }

        const results = await Promise.all(partners.map(async (p) => {
            const digits = String(p.mobile || '').replace(/\D/g, '');
            const dest = digits.length === 10 ? `91${digits}` : (digits.length === 12 && digits.startsWith('91') ? digits : digits);
            if (dest.length < 10) {
                return { name: p.name, mobile: p.mobile, sent: false, error: 'Invalid mobile number' };
            }
            const cleanPartnerName = String(p.name || 'Partner').trim() || 'Partner';
            const bodyPayload = {
                apiKey,
                campaignName,
                destination: dest,
                userName: cleanPartnerName,
                source: 'BizPerform Daily Report',
                templateParams: [cleanPartnerName, formattedDate, manualIncStr, sysIncStr, diffStr, expStr, profStr, txnCountStr]
            };
            try {
                const resp = await fetch(targetUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(bodyPayload)
                });
                let respJson = {};
                try { respJson = await resp.json(); } catch {}
                if (!resp.ok || respJson?.success === false || respJson?.success === 'false') {
                    return {
                        name: cleanPartnerName,
                        mobile: dest,
                        sent: false,
                        error: respJson?.message || respJson?.error || `HTTP ${resp.status}`
                    };
                }
                return { name: cleanPartnerName, mobile: dest, sent: true, templateParams: bodyPayload.templateParams };
            } catch (err) {
                return { name: cleanPartnerName, mobile: dest, sent: false, error: err?.message || 'Network error' };
            }
        }));

        const sentCount = results.filter(r => r.sent).length;
        return {
            sentCount,
            total: results.length,
            results,
            summary: {
                date: formattedDate,
                manualIncome: manualIncStr,
                systemIncome: sysIncStr,
                incomeDiff: diffStr,
                expense: expStr,
                profit: profStr,
                totalTxns: txnCountStr
            },
            error: sentCount === 0 ? (results[0]?.error || 'Failed to deliver WhatsApp messages.') : ''
        };
    } catch (e) {
        return { sentCount: 0, error: e?.message || 'Partner WhatsApp dispatch failed.' };
    }
};

// Helper: get validation diff limit for a given type (cash/online/csp), defaulting to 2000
function getValidationLimit(type) {
    const key = `validate_${type}_diff_limit`;
    const stored = localStorage.getItem(key);
    const val = stored !== null ? parseInt(stored) : NaN;
    return (!isNaN(val) && val > 0) ? val : 2000;
}
// Helper for Firestore calls (maintaining naming for compatibility where possible)
async function loadEntries() {
    if (!db) { console.error("Firestore db not initialized in loadEntries"); return []; }
    try {
        const querySnapshot = await getDocs(collection(db, "entries"));
        return querySnapshot.docs.map(doc => ({ ...doc.data(), firebaseId: doc.id }));
    } catch (e) {
        console.error("Error loading entries: ", e);
        return [];
    }
}

async function saveEntry(entry) {
    if (!db) return null;
    const lockState = window.getDailyRecordLockState ? window.getDailyRecordLockState(entry?.date) : { locked: false };
    if (lockState.locked) {
        throw new Error(`${lockState.title}: ${lockState.message}`);
    }
    try {
        const id = String(entry.id || Date.now());
        const docRef = doc(collection(db, "entries"), id);

        // Ensure id property is a valid string if it exists in the object
        const dataToSave = { ...entry };
        dataToSave.id = id;
        dataToSave.lastManualSaveAt = new Date().toISOString();

        await setDoc(docRef, dataToSave);
        return { message: "Entry saved" };
    } catch (e) {
        console.error("Firestore save error: ", e);
        return null;
    }
}

async function loadCredits() {
    if (!db) { console.error("Firestore db not initialized in loadCredits"); return []; }
    try {
        const querySnapshot = await getDocs(collection(db, "credits"));
        return querySnapshot.docs.map(doc => ({ ...doc.data(), firebaseId: doc.id }));
    } catch (e) {
        console.error("Error loading credits: ", e);
        return [];
    }
}

async function saveCredit(credit) {
    if (!db) { console.error("Firestore db not initialized in saveCredit"); return null; }
    try {
        const id = String(credit.id || Date.now());
        console.log("Saving credit with doc ID:", id, "Data:", credit);
        await setDoc(doc(db, "credits", id), credit);
        console.log("Credit save successful!");
        await updateCreditLedgerTotalPending();
        return { message: "Credit saved" };
    } catch (e) {
        console.error("Firestore save error (credit): ", e);
        alert("Firestore Error (Credit Save): " + e.message);
        return null;
    }
}

async function updateCredits(credits) {
    try {
        const batch = writeBatch(db);
        credits.forEach(credit => {
            const creditRef = doc(db, "credits", credit.id);
            batch.set(creditRef, credit);
        });
        await batch.commit();
        await updateCreditLedgerTotalPending();
        return { message: "Credits updated" };
    } catch (e) {
        console.error("Error updating credits: ", e);
        return null;
    }
}

async function loadCustomers(collectionName = "customers") {
    if (!db) { console.error("Firestore db not initialized in loadCustomers"); return []; }
    try {
        const querySnapshot = await getDocs(collection(db, collectionName));
        return querySnapshot.docs.map(doc => ({ ...doc.data(), firebaseId: doc.id }));
    } catch (e) {
        console.error("Error loading customers: ", e);
        return [];
    }
}

async function updateCreditLedgerTotalPending() {
    try {
        const customers = await loadCustomers();
        const credits = await loadCredits();
        let totalPending = 0;
        customers.forEach(cust => {
            const custCredits = credits.filter(cr => String(cr.customerId) === String(cust.id));
            let custTotal = 0;
            let custPaid = 0;
            custCredits.forEach(cr => {
                custTotal += parseFloat(cr.amount || 0);
                custPaid += parseFloat(cr.paid || 0);
            });
            totalPending += (custTotal - custPaid);
        });
        localStorage.setItem('CREDIT_LEDGER_TOTAL_PENDING', totalPending);
        console.log("[CreditLedgerSync] Updated total pending credit:", totalPending);
        return totalPending;
    } catch (e) {
        console.error("Error updating credit ledger total pending:", e);
        return parseFloat(localStorage.getItem('CREDIT_LEDGER_TOTAL_PENDING')) || 0;
    }
}

async function saveCustomer(customer, collectionName = "customers") {
    if (!db) { console.error("Firestore db not initialized in saveCustomer"); return null; }
    try {
        if (customer && customer.name) {
            customer.name = customer.name.replace(/\s+/g, ' ').trim();
            const existing = await loadCustomers(collectionName);
            const duplicate = existing.find(c => c.name && c.name.replace(/\s+/g, ' ').trim().toLowerCase() === customer.name.toLowerCase() && String(c.id || c.firebaseId) !== String(customer.id || customer.firebaseId));
            if (duplicate) {
                console.warn(`[saveCustomer] Duplicate blocked: "${customer.name}"`);
                throw new Error("Customer already exists in Credit Ledger.");
            }
        }
        const id = String(customer.id || customer.firebaseId || Date.now());
        if (!customer.id) customer.id = id;
        console.log("Saving customer with doc ID:", id, "Data:", customer);
        const docRef = doc(db, collectionName, id);
        await setDoc(docRef, customer, { merge: true });
        console.log("Customer save successful!");
        await updateCreditLedgerTotalPending();
        return { message: "Customer saved" };
    } catch (e) {
        console.error("Firestore save error (customer): ", e);
        alert("Firestore Error: " + e.message);
        return null;
    }
}

async function deleteEntry(id) {
    try {
        // Compatibility: sometimes id is the date string
        await deleteDoc(doc(db, "entries", id.toString()));
        return { message: "Entry deleted" };
    } catch (e) {
        console.error("Error deleting entry: ", e);
        return null;
    }
}

async function deleteCredit(id) {
    try {
        await deleteDoc(doc(db, "credits", id.toString()));
        await updateCreditLedgerTotalPending();
        return { message: "Credit deleted" };
    } catch (e) {
        console.error("Error deleting credit: ", e);
        return null;
    }
}

async function deleteCustomer(id, collectionName = "customers") {
    try {
        // Delete customer and their credits
        const batch = writeBatch(db);
        batch.delete(doc(db, collectionName, id.toString()));

        if (collectionName === "customers") {
            const q = query(collection(db, "credits"), where("customerId", "==", id));
            const snapshots = await getDocs(q);
            snapshots.forEach(s => batch.delete(s.ref));
        }

        await batch.commit();
        if (collectionName === "customers") {
            await updateCreditLedgerTotalPending();
        }
        return { message: "Customer and credits deleted" };
    } catch (e) {
        console.error("Error deleting customer: ", e);
        return null;
    }
}

async function loadDamagedCurrency() {
    if (!db) return {};
    try {
        const docSnap = await getDoc(doc(db, "damaged_currency", "latest"));
        return docSnap.exists() ? docSnap.data() : {};
    } catch (e) {
        console.error("Error loading damaged currency: ", e);
        return {};
    }
}

async function loadCashCalculator(date) {
    if (!db) return {};
    try {
        const d = new Date();
        const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const docId = date || todayStr;

        // Helper: check if a counts object has any real data entered
        const hasRealData = (data) => {
            if (!data) return false;
            return Object.entries(data).some(([k, v]) => k !== 'date' && v !== '' && v !== null && v !== undefined && parseFloat(v) > 0);
        };

        // Try loading specifically for the requested date
        const docSnap = await getDoc(doc(db, "cash_calculator_data", docId));
        if (docSnap.exists()) {
            const data = docSnap.data();
            if (hasRealData(data)) {
                console.log(`[CashCalc] Loaded data for ${docId}`);
                return data;
            }
        }

        // If no data exists for this specific date, return empty to avoid pre-filling old data
        console.log(`[CashCalc] No data for ${docId}, starting fresh`);
        return {};
    } catch (e) {
        console.error("Error loading cash calculator: ", e);
        return {};
    }
}

async function saveCashCalculator(counts, date) {
    if (!db) return null;
    try {
        const docId = date || 'latest';
        await setDoc(doc(db, "cash_calculator_data", docId), { ...counts, date: docId });
        return { message: "Cash calculator saved" };
    } catch (e) {
        console.error("Error saving cash calculator: ", e);
        return null;
    }
}

// Fetch expected system cash for a given date (used by Cash Calculator Modal)
async function fetchSystemCashForModal(dateStr) {
    if (!db || !dateStr) return 0;
    try {
        const [yr, mo, dy] = dateStr.split('-');
        const current = new Date(yr, mo - 1, dy);
        const yesterday = new Date(current);
        yesterday.setDate(current.getDate() - 1);
        const y_yyyy = yesterday.getFullYear();
        const y_mm = String(yesterday.getMonth() + 1).padStart(2, '0');
        const y_dd = String(yesterday.getDate()).padStart(2, '0');
        const yesterdayDateStr = `${y_yyyy}-${y_mm}-${y_dd}`;

        const entriesRef = collection(db, "entries");
        const normDate = (dStr) => {
            if (!dStr) return 0;
            if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                const [y, m, d] = dStr.split('-').map(Number);
                return new Date(y, m - 1, d).getTime();
            }
            const parsed = new Date(dStr);
            return isNaN(parsed) ? 0 : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
        };

        let cashVal = 0;
        const allEntries = [...(window._entriesCache || [])];
        let foundEntry = null;
        if (allEntries.length > 0) {
            const selectedTime = normDate(dateStr);
            allEntries.sort((a, b) => normDate(b.date) - normDate(a.date));
            foundEntry = allEntries.find(e => normDate(e.date) < selectedTime);
        }
        if (!foundEntry) {
            const yesterdayDateQueries = getPossibleDateFormats(yesterdayDateStr);
            const qEntry = query(entriesRef, where("date", "in", yesterdayDateQueries));
            const entrySnap = await getDocs(qEntry);
            if (!entrySnap.empty) {
                foundEntry = entrySnap.docs[0].data();
            } else {
                let lbDate = new Date(current);
                for (let i = 1; i <= 7; i++) {
                    lbDate.setDate(lbDate.getDate() - 1);
                    const lbStr = lbDate.getFullYear() + '-' + String(lbDate.getMonth() + 1).padStart(2, '0') + '-' + String(lbDate.getDate()).padStart(2, '0');
                    const lbQueries = getPossibleDateFormats(lbStr);
                    const lbSnap = await getDocs(query(entriesRef, where("date", "in", lbQueries)));
                    if (!lbSnap.empty) { foundEntry = lbSnap.docs[0].data(); break; }
                }
            }
        }
        const txnRef = collection(db, "daily_transactions");
        let yesterdayWithdrawalCash = 0;
        const selectedTime = normDate(dateStr);
        const isFromJune30_2026 = selectedTime >= new Date('2026-06-30').getTime();
        if (isFromJune30_2026 && foundEntry && foundEntry.date) {
            const dateQueriesYestTxn = getPossibleDateFormats(foundEntry.date);
            const qYestTxn = query(txnRef, where("date", "in", dateQueriesYestTxn));
            const yestTxnSnap = await getDocs(qYestTxn);
            yestTxnSnap.forEach(doc => {
                const t = doc.data();
                if (t.type === 'SHARE_WITHDRAWN' && (t.provider || '').trim().toLowerCase() === 'cash') {
                    yesterdayWithdrawalCash += parseFloat(t.amount || 0);
                }
            });
        }
        if (foundEntry) cashVal = parseFloat(foundEntry.details?.cash || 0) - yesterdayWithdrawalCash;

        const dateQueriesTxn = getPossibleDateFormats(dateStr);
        const qTxn = query(txnRef, where("date", "in", dateQueriesTxn));
        const txnSnap = await getDocs(qTxn);
        txnSnap.forEach(doc => {
            const t = doc.data();
            const amt = parseFloat(t.amount || 0);
            const chg = parseFloat(t.charges || 0);
            const provider = (t.provider || "").trim().toLowerCase();
            if (!['CSP_COMMISSION', 'CSP_SUBSCRIPTION'].includes(t.type)) {
                if (t.chargesType !== 'Online') cashVal += chg;
            }
            if (['AEPS', 'MATM', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'ADMIN_WITHDRAWAL', 'AADHAAR_PAY'].includes(t.type)) {
                cashVal -= amt;
            } else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'ADMIN_DEPOSIT'].includes(t.type)) {
                cashVal += amt;
            } else if (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT', 'OPEN_ACCOUNT'].includes(t.type)) {
                if (t.chargesType !== 'Online') cashVal += amt;
            } else if (t.type === 'JIO_RECHARGE') {
                if (provider === 'cash') cashVal += amt;
            } else if (t.type === 'JIO_TOPUP') {
                if (t.chargesType !== 'Online') cashVal -= chg;
            } else if (t.type === 'CREDIT_GIVEN') {
                if (provider === 'cash') cashVal -= amt;
            } else if (t.type === 'CREDIT_RECEIVED') {
                if (provider === 'cash') cashVal += amt;
            } else if (t.type === 'CUST_MONEY_IN') {
                if (provider === 'cash') cashVal += amt;
            } else if (t.type === 'CUST_MONEY_OUT') {
                if (provider === 'cash') cashVal -= amt;
            } else if (t.type === 'DAILY_EXPENSE') {
                if (provider === 'cash') cashVal -= amt;
            } else if (t.type === 'DAMAGED_CURRENCY') {
                cashVal -= amt;
            } else if (t.type === 'DAMAGED_RECOVERY') {
                if (provider === 'cash') cashVal += amt;
            } else if (t.type === 'OTHER_INCOME') {
                if (provider === 'cash') cashVal += amt;
            } else if (t.type === 'SETTLEMENT') {
                if (t.chargesType !== 'Online') cashVal -= chg;
            } else if (t.type === 'ONLINE_WORK') {
                if (provider === 'cash') cashVal += amt;
            } else if (t.type === 'ADD_CAPITAL') {
                if (provider === 'cash') cashVal += amt;
            } else if (t.type === 'SHARE_WITHDRAWN') {
                if (provider === 'cash') cashVal -= amt;
            } else if (t.type === 'CASH_WITHDRAWAL') {
                cashVal += amt;
            } else if (t.type === 'CASH_DEPOSIT') {
                cashVal -= amt;
            } else if (t.type === 'EMI_COLLECTION' || t.type === 'INTEREST_INCOME' || t.type === 'PROCESSING_FEE') {
                if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) cashVal += amt;
            } else if (t.type === 'EMI_REVERSAL' || t.type === 'EMI_DISBURSEMENT') {
                if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) cashVal -= amt;
            } else if (t.type === 'PENDING_ADD') {
                if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) cashVal -= amt;
            } else if (t.type === 'PENDING_REMOVE') {
                if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) cashVal += amt;
            }
        });
        return cashVal;
    } catch (e) {
        console.error("Error in fetchSystemCashForModal:", e);
        return 0;
    }
}

async function saveDamagedCurrency(counts) {
    if (!db) return null;
    try {
        await setDoc(doc(db, "damaged_currency", "latest"), counts);
        return { message: "Damaged currency saved" };
    } catch (e) {
        console.error("Error saving damaged currency: ", e);
        return null;
    }
}

// --- BEGIN Bank Withdrawals Helpers ---
async function loadBankAccounts() {
    if (!db) return [];
    try {
        const querySnapshot = await getDocs(collection(db, "bank_accounts"));
        const list = querySnapshot.docs.map(doc => {
            const data = doc.data();
            return { ...data, id: data.id || doc.id, firebaseId: doc.id };
        });
        if (!window.cachedBankAccountsMap) window.cachedBankAccountsMap = new Map();
        list.forEach(acc => {
            if (acc.id) window.cachedBankAccountsMap.set(String(acc.id), acc);
        });
        return list;
    } catch (e) {
        console.error("Error loading bank accounts: ", e);
        return [];
    }
}
async function saveBankAccount(account) {
    if (!db) return null;
    try {
        const id = String(account.id || Date.now());
        const docRef = doc(db, "bank_accounts", id);
        // Ensure id is part of the data
        await setDoc(docRef, { ...account, id });
        return { message: "Bank account saved" };
    } catch (e) {
        console.error("Error saving bank account: ", e);
        return null;
    }
}
async function populateBankAccountsDropdown(selectedVal = '') {
    const selectEl = document.getElementById('txn-bank-select');
    const customDropdown = document.getElementById('custom-bank-dropdown');
    const customSearch = document.getElementById('custom-bank-search');
    if (!selectEl) return;
    try {
        const accounts = await loadBankAccounts();
        selectEl.innerHTML = '<option value="">Select Account...</option>';
        if (customDropdown) customDropdown.innerHTML = '';

        const allItemsData = [];

        accounts.forEach(acc => {
            let fullDisplayText = acc.name || '';
            let holder = '';
            let bank = '';
            let number = '';
            let type = 'CURRENT';

            if (acc.name && acc.name.includes('|')) {
                const parts = acc.name.split('|');
                holder = parts[0] || '';
                bank = parts[1] || '';
                number = parts[2] || '';
                type = parts[3] || 'CURRENT';
                fullDisplayText = `${holder.toUpperCase()} â€” ${type.toUpperCase()} â€” ${number}`;
            } else if (acc.name && acc.name.includes(' â€” ')) {
                const parts = acc.name.split(' â€” ');
                holder = parts[0] || '';
                type = parts[1] || 'CURRENT';
                number = parts[2] || '';
                bank = 'BANK';
                fullDisplayText = acc.name;
            } else {
                holder = acc.name ? acc.name.toUpperCase() : '';
                bank = 'BANK';
                fullDisplayText = holder;
            }

            const last4 = number.length >= 4 ? number.slice(-4) : number;
            const singleLineDisplay = `${holder.toUpperCase()} • ${type.toUpperCase()}${last4 ? ` • ${last4}` : ''}`;

            const option = document.createElement('option');
            option.value = fullDisplayText;
            option.setAttribute('data-account-id', acc.id || '');
            option.textContent = fullDisplayText;
            selectEl.appendChild(option);

            allItemsData.push({
                id: acc.id || '',
                fullValue: fullDisplayText,
                singleLine: singleLineDisplay,
                holder: holder.toUpperCase(),
                bank: bank.toUpperCase(),
                type: type.toUpperCase(),
                last4: last4,
                number: number
            });
        });

        if (!customDropdown || !customSearch) {
            if (selectedVal) selectEl.value = selectedVal;
            return;
        }

        const renderDropdownItems = (filterText = '') => {
            customDropdown.innerHTML = '';
            const trimmed = (filterText || '').trim();
            const isFullMatch = allItemsData.some(item => 
                item.singleLine.toLowerCase() === trimmed.toLowerCase() || 
                item.fullValue.toLowerCase() === trimmed.toLowerCase()
            );

            const keywords = (isFullMatch || !trimmed) 
                ? [] 
                : trimmed.toLowerCase().split(/\s+/).filter(k => k.length > 0 && k !== '•' && k !== '&bull;' && k !== '-');

            const filtered = allItemsData.filter(item => {
                if (keywords.length === 0) return true;
                const fullText = `${item.holder} ${item.bank} ${item.type} ${item.number} ${item.last4}`.toLowerCase();
                return keywords.every(kw => fullText.includes(kw));
            });

            if (filtered.length === 0) {
                customDropdown.innerHTML = '<div class="px-3.5 py-3 text-xs text-slate-400 text-center font-medium">No matching accounts found</div>';
                return;
            }

            filtered.forEach(item => {
                const div = document.createElement('div');
                div.className = 'px-3 py-2 hover:bg-primary/10 cursor-pointer transition-colors flex items-center gap-2.5 group/item';
                const bankKey = (item.bank && item.bank !== 'BANK') ? item.bank : item.holder;
                div.innerHTML = `
                    ${renderBankLogoHtml(bankKey, 'size-8', 'rounded-lg')}
                    <div class="min-w-0 flex-1 flex flex-col gap-0.5">
                        <div class="text-xs font-black text-slate-800 dark:text-slate-100 tracking-tight group-hover/item:text-primary transition-colors truncate">${item.holder}</div>
                        <div class="text-[10px] font-semibold text-slate-400 dark:text-slate-500 flex items-center gap-1.5 uppercase truncate">
                            <span class="text-blue-600 dark:text-blue-400 font-bold">${item.bank}</span>
                            <span>•</span>
                            <span class="text-slate-500 dark:text-slate-300 font-bold">${item.type}</span>
                            ${item.last4 ? `<span>•</span><span class="font-mono font-bold text-slate-600 dark:text-slate-300 tracking-wider">${item.last4}</span>` : ''}
                        </div>
                    </div>
                `;

                div.onmousedown = (e) => {
                    e.preventDefault(); // Prevent input blur
                    selectEl.value = item.fullValue;
                    const opts = Array.from(selectEl.options);
                    const matchedIdx = opts.findIndex(o => o.value === item.fullValue);
                    if (matchedIdx >= 0) selectEl.selectedIndex = matchedIdx;
                    
                    customSearch.value = item.singleLine;
                    customDropdown.classList.add('hidden');
                    document.getElementById('custom-bank-arrow')?.classList.remove('rotate-180');
                    selectEl.dispatchEvent(new Event('change'));
                };

                customDropdown.appendChild(div);
            });
        };

        renderDropdownItems();

        window.updateCustomBankSelectDisplay = (valToMatch) => {
            if (!valToMatch) {
                customSearch.value = '';
                return;
            }
            const matched = allItemsData.find(i => i.fullValue === valToMatch || i.singleLine === valToMatch);
            if (matched) {
                customSearch.value = matched.singleLine;
                selectEl.value = matched.fullValue;
            } else {
                customSearch.value = valToMatch;
                selectEl.value = valToMatch;
            }
        };

        const box = document.getElementById('custom-bank-selected-box');
        const arrow = document.getElementById('custom-bank-arrow');

        const openDropdown = () => {
            renderDropdownItems(customSearch.value);
            customDropdown.classList.remove('hidden');
            arrow?.classList.add('rotate-180');
        };

        const closeDropdown = () => {
            customDropdown.classList.add('hidden');
            arrow?.classList.remove('rotate-180');
            if (selectEl.value) {
                const matched = allItemsData.find(i => i.fullValue === selectEl.value);
                if (matched) customSearch.value = matched.singleLine;
            } else {
                customSearch.value = '';
            }
        };

        if (box) {
            box.onclick = (e) => {
                if (e.target === customSearch) return;
                if (customDropdown.classList.contains('hidden')) {
                    customSearch.focus();
                    openDropdown();
                } else {
                    closeDropdown();
                }
            };
        }

        if (customSearch) {
            customSearch.onfocus = () => {
                customSearch.select();
                openDropdown();
            };

            customSearch.oninput = (e) => {
                renderDropdownItems(e.target.value);
                if (customDropdown.classList.contains('hidden')) {
                    customDropdown.classList.remove('hidden');
                    arrow?.classList.add('rotate-180');
                }
            };

            customSearch.onblur = () => {
                setTimeout(closeDropdown, 150);
            };
        }

        if (selectedVal) {
            selectEl.value = selectedVal;
            window.updateCustomBankSelectDisplay(selectedVal);
        }
    } catch (e) {
        console.error('Error populating bank accounts:', e);
    }
}
window.populateBankAccountsDropdown = populateBankAccountsDropdown;
async function loadBankWithdrawals() {
    if (!db) return [];
    try {
        const querySnapshot = await getDocs(collection(db, "bank_withdrawals"));
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return { ...data, id: data.id || doc.id, firebaseId: doc.id };
        });
    } catch (e) {
        console.error("Error loading bank withdrawals: ", e);
        return [];
    }
}
async function saveBankWithdrawal(withdrawal) {
    if (!db) return null;
    try {
        const id = String(withdrawal.id || Date.now());
        const docRef = doc(db, "bank_withdrawals", id);
        await setDoc(docRef, { ...withdrawal, id });
        return { message: "Withdrawal saved" };
    } catch (e) {
        console.error("Error saving withdrawal: ", e);
        return null;
    }
}
async function deleteBankWithdrawal(id) {
    try {
        await deleteDoc(doc(db, "bank_withdrawals", id.toString()));
        return { message: "Withdrawal deleted" };
    } catch (e) {
        console.error("Error deleting withdrawal: ", e);
        return null;
    }
}
// --- END Bank Withdrawals Helpers ---

async function clearDatabase() {
    try {
        const collections = ['entries', 'credits', 'customers'];
        for (const colName of collections) {
            const snapshot = await getDocs(collection(db, colName));
            const docs = snapshot.docs;

            // Delete in batches of 500
            for (let i = 0; i < docs.length; i += 500) {
                const batch = writeBatch(db);
                const chunk = docs.slice(i, i + 500);
                chunk.forEach(doc => batch.delete(doc.ref));
                await batch.commit();
            }
        }
        return { success: true, message: "Database cleared" };
    } catch (e) {
        console.error("Error clearing database: ", e);
        return { success: false, error: e.message };
    }
}

// Auto-dedup: remove duplicate entries for the same date, keep the one with most income
async function deduplicateEntries() {
    try {
        const snapshot = await getDocs(collection(db, "entries"));
        const allDocs = snapshot.docs.map(d => ({ firebaseId: d.id, ref: d.ref, ...d.data() }));

        // Group by date
        const byDate = {};
        allDocs.forEach(e => {
            if (!byDate[e.date]) byDate[e.date] = [];
            byDate[e.date].push(e);
        });

        const batch = writeBatch(db);
        let dupCount = 0;
        Object.values(byDate).forEach(group => {
            if (group.length > 1) {
                // Keep the entry with the highest income (most complete data)
                group.sort((a, b) => (b.income || 0) - (a.income || 0));
                // Delete all but the first (best)
                group.slice(1).forEach(dup => {
                    batch.delete(dup.ref);
                    dupCount++;
                });
            }
        });

        if (dupCount > 0) {
            await batch.commit();
            console.log(`Deduplication complete: removed ${dupCount} duplicate entry/entries.`);
        }
    } catch (e) {
        console.error("Dedup error:", e);
    }
}

async function bulkImport(data) {
    try {
        const batch = writeBatch(db);
        if (data.entries) data.entries.forEach(e => batch.set(doc(db, 'entries', e.id.toString()), e));
        if (data.credits) data.credits.forEach(c => batch.set(doc(db, 'credits', c.id.toString()), c));
        if (data.customers) data.customers.forEach(cust => batch.set(doc(db, 'customers', cust.id.toString()), cust));
        await batch.commit();
        return { message: "Data imported" };
    } catch (e) {
        console.error("Error during bulk import: ", e);
        return null;
    }
}

// Migration from localStorage to SQLite
async function migrateToDatabase() {
    const STORAGE_KEY = 'biz_perf_entries';
    const CREDIT_STORAGE_KEY = 'biz_perf_credits';
    const CUSTOMER_STORAGE_KEY = 'biz_perf_customers';

    const localEntries = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    const localCredits = JSON.parse(localStorage.getItem(CREDIT_STORAGE_KEY) || '[]');
    const localCustomers = JSON.parse(localStorage.getItem(CUSTOMER_STORAGE_KEY) || '[]');

    if (localEntries.length > 0 || localCredits.length > 0 || localCustomers.length > 0) {
        console.log('Migrating data to database...');

        for (const customer of localCustomers) {
            await saveCustomer(customer);
        }
        for (const credit of localCredits) {
            await saveCredit(credit);
        }
        for (const entry of localEntries) {
            await saveEntry({ ...entry, id: existingEntryId || entry.id });
        }

        console.log('Migration complete. Clearing localStorage...');
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(CREDIT_STORAGE_KEY);
        localStorage.removeItem(CUSTOMER_STORAGE_KEY);
    }
}

// Formatting currency
function formatCurrency(amount) {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(amount);
}

function formatStandardDate(dateStr) {
    if (!dateStr) return '';
    if (/^\d{2}-\d{2}-\d{4}$/.test(dateStr)) return dateStr;
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return dateStr;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}-${month}-${year}`;
}

function getDailyOnlyPending(details) {
    if (!details) return 0;
    if (details.pending_daily !== undefined && details.pending_daily !== null && details.pending_daily !== '') {
        return parseFloat(details.pending_daily) || 0;
    }
    return parseFloat(details.pending || 0) || 0;
}

function normalizeToIsoDate(dStr, tsFallback = null) {
    if (dStr) {
        const s = String(dStr).trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
        const dmy = s.match(/^(\d{2})-(\d{2})-(\d{4})$/);
        if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
        const parsed = new Date(s);
        if (!isNaN(parsed.getTime())) {
            const y = parsed.getFullYear();
            const m = String(parsed.getMonth() + 1).padStart(2, '0');
            const d = String(parsed.getDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        }
    }
    if (tsFallback && typeof tsFallback.toDate === 'function') {
        const parsed = tsFallback.toDate();
        const y = parsed.getFullYear();
        const m = String(parsed.getMonth() + 1).padStart(2, '0');
        const d = String(parsed.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    if (tsFallback && tsFallback.seconds) {
        const parsed = new Date(tsFallback.seconds * 1000);
        const y = parsed.getFullYear();
        const m = String(parsed.getMonth() + 1).padStart(2, '0');
        const d = String(parsed.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    return '';
}

// Compute live Daily/Bank Pending opening balance directly from daily_transactions
// so deleting/editing past pending records stays 100% synced with pending-code.html.
async function computeLiveDailyPendingOpening(targetDateStr, fallbackDetails = null) {
    try {
        const targetIso = normalizeToIsoDate(targetDateStr);
        if (!targetIso) return getDailyOnlyPending(fallbackDetails);
        const snap = await getDocs(
            query(collection(db, "daily_transactions"), where("type", "in", ["PENDING_ADD", "PENDING_REMOVE"]))
        );
        let net = 0;
        snap.forEach(docSnap => {
            const t = docSnap.data();
            const tIso = normalizeToIsoDate(t.date, t.timestamp);
            if (!tIso || tIso < targetIso) {
                const amt = parseFloat(t.amount || 0);
                if (t.type === 'PENDING_ADD') net += amt;
                else if (t.type === 'PENDING_REMOVE') net -= amt;
            }
        });
        return Math.round(net * 100) / 100;
    } catch (e) {
        console.warn('[PendingSync] Live pending calculation fallback:', e);
        return getDailyOnlyPending(fallbackDetails);
    }
}
window._computeLiveDailyPendingOpening = computeLiveDailyPendingOpening;

async function fetchMobileFinancePendingSummary() {
    try {
        const snap = await getDocs(collection(db, 'emi_finance_accounts'));
        let total = 0;
        let dealerTotal = 0;
        let activeCount = 0;
        snap.forEach(d => {
            const a = d.data();
            const isEligible = (a.dealerPayout?.enabled && Number(a.dealerPayout?.amount || 0) > 0) || Number(a.financePrincipal || 0) > 0;
            if (!isEligible) return;
            const dealerBase = Number(a.dealerPayout?.enabled ? (a.dealerPayout?.amount || 0) : (a.basePrincipal || a.financePrincipal || 0));
            dealerTotal += dealerBase;
            if (a.status === 'ACTIVE') {
                activeCount++;
                const paidPrin = Number(a.paidPrincipal || 0);
                total += Math.max(0, Math.round((dealerBase - paidPrin) * 100) / 100);
            }
        });
        total = Math.round(total * 100) / 100;
        localStorage.setItem('EMI_FINANCE_TOTAL_PENDING', String(total));
        return { total, dealerTotal: Math.round(dealerTotal * 100) / 100, activeCount };
    } catch (e) {
        console.warn('[PendingSync] Mobile Finance fetch failed:', e);
        return { total: parseFloat(localStorage.getItem('EMI_FINANCE_TOTAL_PENDING')) || 0, dealerTotal: 0, activeCount: 0 };
    }
}

// Formula: Opening Balance = Previous Day Closing + Same Day Capital Add
function calculateOpeningBalance(prevClosing, capitalAdd) {
    return (parseFloat(prevClosing) || 0) + (parseFloat(capitalAdd) || 0);
}

// Logic for Add Entry form
async function initAddEntry() {
    const form = document.getElementById('add-entry-form');
    if (!form) return;

    let existingEntryId = null; // tracks Firestore ID of existing entry for current date
    let currentSystemOnline = 0;

    const fetchSystemOnline = async (dateStr) => {
        if (!dateStr) return 0;

        try {
            // 1. Get Opening Balances from Previous Day
            const normDate = (dStr) => {
                if (!dStr) return 0;
                if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                    const [y, m, d] = dStr.split('-').map(Number);
                    return new Date(y, m - 1, d).getTime();
                }
                const parsed = new Date(dStr);
                return isNaN(parsed) ? 0 : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
            };

            const selectedTime = normDate(dateStr);
            const allEntries = [...(window._entriesCache || [])];
            let prevEntry = null;

            if (allEntries.length > 0) {
                // Sort descending and find most recent entry BEFORE selected date
                allEntries.sort((a, b) => normDate(b.date) - normDate(a.date));
                prevEntry = allEntries.find(e => normDate(e.date) < selectedTime);
            }

            // Fallback: Direct Firestore query if cache doesn't have it
            if (!prevEntry) {
                const [y, m, d] = dateStr.split('-').map(Number);
                let lbDate = new Date(y, m - 1, d);
                for (let i = 0; i < 7; i++) {
                    lbDate.setDate(lbDate.getDate() - 1);
                    const lbStr = lbDate.getFullYear() + '-' + String(lbDate.getMonth() + 1).padStart(2, '0') + '-' + String(lbDate.getDate()).padStart(2, '0');
                    const lbQueries = getPossibleDateFormats(lbStr);
                    const lbSnap = await getDocs(query(collection(db, "entries"), where("date", "in", lbQueries)));
                    if (!lbSnap.empty) {
                        prevEntry = lbSnap.docs[0].data();
                        break;
                    }
                }
            }

            const details = prevEntry?.details || {};

            const getOnlineDest = (prov) => {
                const lower = (prov || '').toLowerCase();
                if (lower.includes('parsu')) return 'online_p1';
                if (lower.includes('shop')) return 'online_p2';
                if (lower.includes('dalai')) return 'online_p3';
                return 'other';
            };

            // Adjust opening balances by subtracting yesterday's online share withdrawals starting from June 30, 2026
            let yesterdayWithdrawalsOnline = 0;
            const yesterdaySubWithdrawals = {};

            const isFromJune30_2026 = selectedTime >= new Date('2026-06-30').getTime();

            if (isFromJune30_2026 && prevEntry && prevEntry.date) {
                const dateQueriesYestTxn = getPossibleDateFormats(prevEntry.date);
                const qYestTxn = query(collection(db, "daily_transactions"), where("date", "in", dateQueriesYestTxn));
                const yestTxnSnap = await getDocs(qYestTxn);
                yestTxnSnap.forEach(doc => {
                    const t = doc.data();
                    if (t.type === 'SHARE_WITHDRAWN' && (t.provider || '').trim().toLowerCase() !== 'cash') {
                        const amt = parseFloat(t.amount || 0);
                        yesterdayWithdrawalsOnline += amt;
                        const dest = getOnlineDest(t.depositBy);
                        yesterdaySubWithdrawals[dest] = (yesterdaySubWithdrawals[dest] || 0) + amt;
                    }
                });
            }

            const opRoinet1 = Number(details.roinet_1 || 0);
            const opRoinet2 = Number(details.roinet_2 || 0);
            const opAirtel1 = Number(details.airtel_1 || 0);
            const opAirtel2 = Number(details.airtel_2 || 0);
            const opSpice = Number(details.spicemoney || 0);
            const roinetFallback = (opRoinet1 || opRoinet2 || opAirtel1 || opAirtel2 || opSpice) ? 0 : Number(details.roinet || 0);

            const opCgb1 = Number(details.cgb_1 || details.crgb_1 || 0);
            const opCgb2 = Number(details.cgb_2 || details.crgb_2 || 0);
            const opCgbTotal = (opCgb1 || opCgb2) ? (opCgb1 + opCgb2) : Number(details.crgb_bc || details.go2sms || 0);
            const opCgb1Final = (opCgb1 || opCgb2) ? opCgb1 : opCgbTotal;
            const opCgb2Final = opCgb2;

            const opValues = {
                online: Number(details.online || 0) - yesterdayWithdrawalsOnline,
                online_p1: Number(details.online_p1 || 0) - (yesterdaySubWithdrawals['online_p1'] || 0),
                online_p2: Number(details.online_p2 || 0) - (yesterdaySubWithdrawals['online_p2'] || 0),
                online_p3: Number(details.online_p3 || 0) - (yesterdaySubWithdrawals['online_p3'] || 0),
                other: Number(details.other || 0) - (yesterdaySubWithdrawals['other'] || 0),
                roinet_1: opRoinet1,
                roinet_2: opRoinet2,
                airtel_1: opAirtel1,
                airtel_2: opAirtel2,
                spicemoney: opSpice,
                roinet_fallback: roinetFallback,
                jio: Number(details.jio || 0),
                crgb_bc: opCgbTotal,
                cgb_1: opCgb1Final,
                cgb_2: opCgb2Final,
                pending: await computeLiveDailyPendingOpening(dateStr, details),
                deposit: Number(details.deposit || 0),
                capital: Number(details.capital || 0),
                damaged: Number(details.damages || 0)
            };

            // 2. Fetch Today's Transactions
            const txnRef = collection(db, "daily_transactions");
            const dateQueriesTxn = getPossibleDateFormats(dateStr);
            const txnSnap = await getDocs(query(txnRef, where("date", "in", dateQueriesTxn)));
            const txns = txnSnap.docs.map(doc => doc.data());

            // 3. Calculate Deltas for each online module
            const deltas = { online: 0, online_p1: 0, online_p2: 0, online_p3: 0, other: 0, roinet_1: 0, roinet_2: 0, airtel_1: 0, airtel_2: 0, spicemoney: 0, roinet_fallback: 0, jio: 0, crgb_bc: 0, cgb_1: 0, cgb_2: 0, pending: 0, deposit: 0, capital: 0, withdrawal: 0, expense: 0, damaged: 0, expenseDetails: {} };

            const updateCgbSubDelta = (providerStr, amount, isAdd) => {
                if (!providerStr) return;
                const p = String(providerStr).trim().toLowerCase().replace(/[\s\-_]+/g, '');
                const diff = isAdd ? amount : -amount;
                if (p.includes('dalai') || p.includes('cgb2') || p.includes('crgb2')) {
                    deltas.cgb_2 += diff;
                } else {
                    deltas.cgb_1 += diff;
                }
            };



            const updateOnlineSubDelta = (prov, amount, isAdd) => {
                const dest = getOnlineDest(prov);
                const diff = isAdd ? amount : -amount;
                deltas[dest] += diff;
            };

            const updateSubAccountDelta = (providerStr, amount, isAdd) => {
                if (!providerStr) return;
                const prov = String(providerStr).trim().toLowerCase().replace(/[\s\-_]+/g, '');
                const diff = isAdd ? amount : -amount;
                if (prov.includes('roinet(parsu)') || prov.includes('roinetparsu') || prov === 'roinet1') deltas.roinet_1 += diff;
                else if (prov.includes('roinet(dalai)') || prov.includes('roinetdalai') || prov === 'roinet2') deltas.roinet_2 += diff;
                else if (prov.includes('airtel(parsu)') || prov.includes('airtelparsu') || prov === 'airtel1') deltas.airtel_1 += diff;
                else if (prov.includes('airtel(dalai)') || prov.includes('airteldalai') || prov === 'airtel2') deltas.airtel_2 += diff;
                else if (prov.includes('spicemoney') || prov.includes('spice')) deltas.spicemoney += diff;
                else if (prov.includes('airtel')) deltas.airtel_1 += diff; 
                else if (prov.includes('roinet')) deltas.roinet_fallback += diff; 
            };

            txns.forEach(t => {
                const amt = parseFloat(t.amount || 0);
                const chg = parseFloat(t.charges || 0);
                const provider = (t.provider || "").trim().toLowerCase();

                // Track charges if they are Online
                if (!['CSP_COMMISSION'].includes(t.type)) {
                    if (t.chargesType === 'Online') {
                        deltas.online += chg;
                        updateOnlineSubDelta(t.chargesAccount || t.receivedIn || t.depositBy || provider, chg, true);
                    }
                }

                if (['AEPS', 'MATM', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'ADMIN_WITHDRAWAL'].includes(t.type)) {
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        updateSubAccountDelta(provider, amt, true);
                    } else if (provider.includes('crgb') || provider.includes('cgb')) {
                        deltas.crgb_bc += amt;
                        updateCgbSubDelta(t.provider, amt, true);
                    } else if (provider.includes('jio')) {
                        deltas.jio += amt;
                    } else {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.depositBy, amt, true);
                    }
                } else if (t.type === 'AADHAAR_PAY') {
                    const provCharge = parseFloat(t.providerCharge || 0);
                    const walletCredit = amt - provCharge;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        updateSubAccountDelta(provider, walletCredit, true);
                    } else if (provider.includes('crgb') || provider.includes('cgb')) {
                        deltas.crgb_bc += walletCredit;
                        updateCgbSubDelta(t.provider, walletCredit, true);
                    } else if (provider.includes('jio')) {
                        deltas.jio += walletCredit;
                    } else {
                        deltas.online += walletCredit;
                        updateOnlineSubDelta(t.depositBy, walletCredit, true);
                    }
                    if (provCharge > 0) {
                        deltas.expense += provCharge;
                        deltas.expenseDetails['Aadhaar Pay Charges'] = (deltas.expenseDetails['Aadhaar Pay Charges'] || 0) + provCharge;
                    }
                } else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'ADMIN_DEPOSIT'].includes(t.type)) {
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        updateSubAccountDelta(provider, amt, false);
                    } else if (provider.includes('crgb') || provider.includes('cgb')) {
                        deltas.crgb_bc -= amt;
                        updateCgbSubDelta(t.provider, amt, false);
                    } else if (provider.includes('jio')) {
                        deltas.jio -= amt;
                    } else {
                        deltas.online -= amt;
                        updateOnlineSubDelta(t.depositBy, amt, false);
                    }
                } else if (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(t.type)) {
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        updateSubAccountDelta(provider, amt, false);
                    } else if (provider.includes('crgb') || provider.includes('cgb')) {
                        deltas.crgb_bc -= amt;
                        updateCgbSubDelta(t.provider, amt, false);
                    } else {
                        deltas.online -= amt;
                        updateOnlineSubDelta(provider, amt, false);
                    }
                    if (t.type !== 'PAN_CARD') {
                        if (t.chargesType === 'Online') {
                            deltas.online += amt;
                            updateOnlineSubDelta(t.chargesAccount || t.depositBy, amt, true);
                        }
                    }
                } else if (t.type === 'OPEN_ACCOUNT') {
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        updateSubAccountDelta(provider, amt, false);
                    }
                    if (t.chargesType === 'Online') {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.chargesAccount || t.depositBy, amt, true);
                    }
                } else if (t.type === 'JIO_RECHARGE') {
                    deltas.jio -= amt;
                    if (provider !== 'cash') {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.receivedIn || t.depositBy, amt, true);
                    }
                } else if (t.type === 'JIO_TOPUP') {
                    deltas.jio += (amt + chg);
                    deltas.online -= amt;
                    updateOnlineSubDelta(t.depositBy, amt, false);
                    if (t.chargesType === 'Online') {
                        deltas.online -= chg;
                        updateOnlineSubDelta(t.chargesAccount || t.depositBy, chg, false);
                    }
                } else if (['CSP_COMMISSION'].includes(t.type)) {
                    if (provider.includes('crgb') || provider.includes('cgb')) {
                        deltas.crgb_bc += chg;
                        updateCgbSubDelta(t.provider, chg, true);
                    }
                    else if (provider.includes('jio')) deltas.jio += chg;
                    else updateSubAccountDelta(provider, chg, true);
                } else if (t.type === 'GOLD_SIP') {
                    deltas.online -= amt;
                    updateOnlineSubDelta(t.depositBy || 'shop', amt, false);
                    deltas.expense += amt;
                    deltas.expenseDetails['gold_sip'] = (deltas.expenseDetails['gold_sip'] || 0) + amt;
                } else if (t.type === 'CREDIT_GIVEN') {
                    if (provider !== 'cash') {
                        deltas.online -= amt;
                        updateOnlineSubDelta(t.depositBy, amt, false);
                    }
                } else if (t.type === 'CREDIT_RECEIVED') {
                    if (provider !== 'cash') {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.depositBy, amt, true);
                    }
                } else if (t.type === 'CUST_MONEY_IN') {
                    if (provider !== 'cash') {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.depositBy, amt, true);
                    }
                    deltas.deposit += amt;
                } else if (t.type === 'CUST_MONEY_OUT') {
                    if (provider !== 'cash') {
                        deltas.online -= amt;
                        updateOnlineSubDelta(t.depositBy, amt, false);
                    }
                    deltas.deposit -= amt;
                } else if (t.type === 'DAILY_EXPENSE') {
                    if (provider !== 'cash') {
                        deltas.online -= amt;
                        updateOnlineSubDelta(t.depositBy, amt, false);
                    }
                    deltas.expense += amt;
                    const catMap = {
                        'PERSONAL EXPENSE': 'personal_expense',
                        'SALARY EXPENSE': 'salary_expense',
                        'ELECTRICITY EXPENSE': 'electricity_expense',
                        'SHOP RENT EXPENSE': 'shop_rent_expense',
                        'BUSINESS DEVLOPMENT': 'business_development',
                        'SETTLEMENT CHARGES': 'settlement_charges',
                        'INTERNET EXPENSE': 'internet_expense',
                        'GOLD SIP': 'gold_sip'
                    };
                    const catId = catMap[t.note] || 'other_expense';
                    deltas.expenseDetails[catId] = (deltas.expenseDetails[catId] || 0) + amt;
                } else if (t.type === 'CSP_SUBSCRIPTION') {
                    // Deduct from the specific CSP sub-account (provider field stores the CSP provider)
                    const cspProv = (t.provider || '').trim().toLowerCase();
                    if (cspProv.includes('roinet') || cspProv.includes('airtel') || cspProv.includes('spicemoney')) {
                        updateSubAccountDelta(t.provider, amt, false);
                    } else if (cspProv.includes('crgb') || cspProv.includes('cgb')) {
                        deltas.crgb_bc -= amt;
                        updateCgbSubDelta(t.provider, amt, false);
                    } else {
                        // fallback: deduct from online
                        deltas.online -= amt;
                        updateOnlineSubDelta(t.depositBy, amt, false);
                    }
                    deltas.expense += amt;
                    deltas.expenseDetails['csp_subscription'] = (deltas.expenseDetails['csp_subscription'] || 0) + amt;
                } else if (t.type === 'DAMAGED_CURRENCY') {
                    deltas.damaged += amt;
                } else if (t.type === 'DAMAGED_RECOVERY') {
                    deltas.damaged -= amt;
                    if (provider !== 'cash') {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.depositBy || provider, amt, true);
                        if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) updateSubAccountDelta(provider, amt, true);
                        else if (provider.includes('crgb') || provider.includes('cgb')) {
                            deltas.crgb_bc += amt;
                            updateCgbSubDelta(t.provider, amt, true);
                        }
                        else if (provider.includes('jio')) deltas.jio += amt;
                    }
                } else if (t.type === 'OTHER_INCOME') {
                    if (provider !== 'cash') {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.depositBy, amt, true);
                    }
                } else if (t.type === 'SETTLEMENT') {
                    deltas.online += amt;
                    updateOnlineSubDelta(t.depositBy || provider, amt, true);
                    if (t.chargesType === 'Online') {
                        deltas.online -= chg;
                        updateOnlineSubDelta(t.chargesAccount || t.depositBy || provider, chg, false);
                    }
                    const totalDeduction = amt + chg;
                    deltas.expense += chg;
                    deltas.expenseDetails['settlement_charges'] = (deltas.expenseDetails['settlement_charges'] || 0) + chg;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) updateSubAccountDelta(provider, totalDeduction, false);
                    else if (provider.includes('crgb') || provider.includes('cgb')) {
                        deltas.crgb_bc -= totalDeduction;
                        updateCgbSubDelta(t.provider, totalDeduction, false);
                    }
                    else if (provider.includes('jio')) deltas.jio -= totalDeduction;
                    else {
                        deltas.online -= totalDeduction;
                        updateOnlineSubDelta(t.depositBy, totalDeduction, false);
                    }
                } else if (t.type === 'ONLINE_WORK') {
                    deltas.online -= amt;
                    updateOnlineSubDelta(t.depositBy, amt, false);
                    if (provider !== 'cash') {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.receivedIn, amt, true);
                    }
                } else if (t.type === 'ADD_CAPITAL') {
                    if (provider !== 'cash') {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.depositBy, amt, true);
                    }
                    deltas.capital += amt;
                } else if (t.type === 'SHARE_WITHDRAWN') {
                    if (provider !== 'cash') {
                        deltas.online -= amt;
                        updateOnlineSubDelta(t.depositBy, amt, false);
                    }
                    deltas.withdrawal += amt;
                } else if (t.type === 'PENDING_ADD') {
                    deltas.pending += amt;
                    if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) {
                        deltas.cash -= amt;
                    } else {
                        deltas.online -= amt;
                        updateOnlineSubDelta(t.depositBy, amt, false);
                    }
                } else if (t.type === 'PENDING_REMOVE') {
                    deltas.pending -= amt;
                    if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) {
                        deltas.cash += amt;
                    } else {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.depositBy, amt, true);
                    }
                } else if (t.type === 'CASH_WITHDRAWAL') {
                    deltas.online -= amt;
                    updateOnlineSubDelta(t.depositBy, amt, false);
                } else if (t.type === 'CASH_DEPOSIT') {
                    deltas.online += amt;
                    updateOnlineSubDelta(t.depositBy, amt, true);
                } else if (t.type === 'ONLINE_EXCHANGE') {
                    // Source account (paymentApp) loses amount
                    const sourceAcct = t.paymentApp || '';
                    // Destination account (provider) gains amount
                    const destAcct = t.provider || '';
                    updateOnlineSubDelta(sourceAcct, amt, false); // minus from source
                    updateOnlineSubDelta(destAcct, amt, true);    // plus to destination
                } else if (t.type === 'CSP_WALLET_LOAD') {
                    // Debited account (paymentApp / depositBy) loses amount
                    const sourceAcct = t.paymentApp || t.depositBy || '';
                    // Credited wallet (provider) gains amount
                    const destWallet = (t.provider || '').trim().toLowerCase();
                    deltas.online -= amt;
                    updateOnlineSubDelta(sourceAcct, amt, false);
                    if (destWallet.includes('crgb') || destWallet.includes('cgb')) {
                        deltas.crgb_bc += amt;
                        updateCgbSubDelta(t.provider, amt, true);
                    } else {
                        updateSubAccountDelta(destWallet, amt, true);
                    }
                } else if (t.type === 'EMI_COLLECTION' || t.type === 'INTEREST_INCOME' || t.type === 'PROCESSING_FEE') {
                    if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) {
                        deltas.cash = (deltas.cash || 0) + amt;
                    } else {
                        deltas.online += amt;
                        updateOnlineSubDelta(t.depositBy || t.provider, amt, true);
                    }
                } else if (t.type === 'EMI_REVERSAL' || t.type === 'EMI_DISBURSEMENT') {
                    if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) {
                        deltas.cash = (deltas.cash || 0) - amt;
                    } else {
                        deltas.online -= amt;
                        updateOnlineSubDelta(t.depositBy || t.provider, amt, false);
                    }
                }
            });

            // 4. Calculate Closing Balances and use the requested Reduce pattern
            const data = {};
            const ONLINE_FIELDS = ["online", "roinet_1", "roinet_2", "airtel_1", "airtel_2", "spicemoney", "roinet_fallback", "jio", "crgb_bc", "pending"];
            const ALL_SYNC_FIELDS = ["online", "online_p1", "online_p2", "online_p3", "other", "roinet_1", "roinet_2", "airtel_1", "airtel_2", "spicemoney", "roinet_fallback", "jio", "crgb_bc", "cgb_1", "cgb_2", "pending", "deposit", "capital", "withdrawal", "expense", "damaged"];

            ALL_SYNC_FIELDS.forEach(key => {
                data[key] = { closing: (opValues[key] || 0) + (deltas[key] || 0) };
            });

            const dailyPendingClosing = Math.round(Number(data.pending?.closing || 0) * 100) / 100;
            const finInfo = await fetchMobileFinancePendingSummary();
            data.pending_daily = dailyPendingClosing;
            data.pending_finance = finInfo.total;
            data.pending = { closing: Math.round((dailyPendingClosing + finInfo.total) * 100) / 100 };

            const expectedOnline = ONLINE_FIELDS.reduce(
                (sum, key) => sum + Number(data[key]?.closing || 0),
                0
            );

            return { total: expectedOnline, breakdown: { ...data, expenseDetails: deltas.expenseDetails } };
        } catch (e) {
            console.error("Error fetching system online:", e);
            return { total: 0, breakdown: {} };
        }
    };

    const updateOnlineComparison = () => {
        const manualTotalDisplay = document.getElementById('manual-online-total');
        const systemDisplay = document.getElementById('system-online-val');
        const diffDisplay = document.getElementById('online-diff-val');

        const v = (id) => parseFloat(document.getElementById(id)?.value) || 0;
        const manualTotal = v('online') + v('roinet') + v('jio') + v('go2sms') + v('pending');

        if (manualTotalDisplay) manualTotalDisplay.innerText = formatCurrency(manualTotal);
        if (systemDisplay) systemDisplay.innerText = formatCurrency(currentSystemOnline);

        if (diffDisplay) {
            const diff = manualTotal - currentSystemOnline;
            diffDisplay.innerText = formatCurrency(diff);

            if (Math.abs(diff) < 0.01) {
                diffDisplay.className = 'text-xs font-black italic text-slate-400';
            } else if (diff > 0) {
                diffDisplay.className = 'text-xs font-black italic text-emerald-500';
            } else {
                diffDisplay.className = 'text-xs font-black italic text-rose-500';
            }
        }
    };

    const datePicker = document.getElementById('entry-date-picker');
    const formTitle = document.getElementById('form-title');
    const formSubtitle = document.getElementById('form-subtitle');
    const submitBtn = document.getElementById('submit-btn');
    const submitIcon = document.getElementById('submit-icon');
    const submitText = document.getElementById('submit-text');
    const verifyBtn = document.getElementById('verify-entry-btn');

    let syncListenerUnsubscribe = null;
    let verifyStage = 'NONE'; // 'NONE' | 'AUDIT_READY' | 'CONFIRMED'
    let isVerifyingNow = false;
    let _suppressVerifyReset = false;

    const invalidateVerification = () => {
        if (_suppressVerifyReset) return;
        verifyStage = 'NONE';
        const reconSec = document.getElementById('add-entry-recon-section');
        if (reconSec) reconSec.classList.add('hidden');
        applyDailyRecordLockState();
    };

    const applyDailyRecordLockState = () => {
        const activeDate = datePicker?.value || '';
        const lockState = window.getDailyRecordLockState
            ? window.getDailyRecordLockState(activeDate)
            : { locked: false, mode: 'DISABLED', date: activeDate, title: '', message: '' };
        const isAdminUser = (localStorage.getItem('auth_userRole') || sessionStorage.getItem('userRole') || '').toLowerCase() === 'admin';

        // 1. Top Banner Message
        const bannerEl = document.getElementById('daily-record-lock-banner');
        if (bannerEl) {
            if (lockState.mode === 'AUTO_LOCKED') {
                bannerEl.className = 'mb-4 rounded-2xl border border-rose-500/35 bg-rose-500/10 dark:bg-rose-950/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3';
                bannerEl.innerHTML = `
                    <div class="flex items-start sm:items-center gap-3 min-w-0">
                        <div class="size-9 rounded-xl bg-rose-500/20 text-rose-500 border border-rose-500/30 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                            <span class="material-symbols-outlined text-lg font-bold">lock</span>
                        </div>
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-xs sm:text-sm font-black text-rose-600 dark:text-rose-400">${lockState.title}</span>
                                <span class="px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-rose-500/20 text-rose-500 border border-rose-500/30">Read Only</span>
                            </div>
                            <p class="text-[11px] sm:text-xs font-semibold text-rose-700/90 dark:text-rose-200/90 mt-0.5">${lockState.message}</p>
                        </div>
                    </div>
                    ${isAdminUser ? `
                        <a href="settings-code.html" class="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black tracking-wide shadow-sm inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap transition-all">
                            <span class="material-symbols-outlined text-sm">lock_open</span>Unlock in App Settings
                        </a>
                    ` : `
                        <span class="px-3 py-1.5 rounded-xl bg-rose-500/15 text-rose-500 border border-rose-500/25 text-[11px] font-black shrink-0 whitespace-nowrap">Locked · Ask Admin</span>
                    `}
                `;
            } else if (lockState.mode === 'ADMIN_UNLOCKED') {
                bannerEl.className = 'mb-4 rounded-2xl border border-amber-500/35 bg-amber-500/10 dark:bg-amber-950/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3';
                bannerEl.innerHTML = `
                    <div class="flex items-start sm:items-center gap-3 min-w-0">
                        <div class="size-9 rounded-xl bg-amber-500/20 text-amber-500 border border-amber-500/30 flex items-center justify-center shrink-0 mt-0.5 sm:mt-0">
                            <span class="material-symbols-outlined text-lg font-bold">lock_open</span>
                        </div>
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="text-xs sm:text-sm font-black text-amber-600 dark:text-amber-400">${lockState.title}</span>
                                <span class="px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30">Editable Now</span>
                            </div>
                            <p class="text-[11px] sm:text-xs font-semibold text-amber-700/90 dark:text-amber-200/90 mt-0.5">${lockState.message}</p>
                        </div>
                    </div>
                    ${isAdminUser ? `
                        <a href="settings-code.html" class="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black tracking-wide shadow-sm inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap transition-all">
                            <span class="material-symbols-outlined text-sm">settings</span>Manage Lock in Settings
                        </a>
                    ` : ''}
                `;
            } else {
                bannerEl.className = 'hidden mb-4';
                bannerEl.innerHTML = '';
            }
        }

        // 2. Subtitle & Footer Note
        if (formSubtitle) {
            formSubtitle.textContent = lockState.locked
                ? `LOCKED (${lockState.date}) — Editing is disabled after the 10:00 PM cutoff (unlock in Admin App Settings).`
                : (existingEntryId ? `Modifying the record for ${lockState.date}` : "Please fill in the performance metrics for today's business activity.");
        }
        const footerNoteEl = document.getElementById('entry-footer-note');
        const footerIconEl = document.getElementById('entry-footer-icon');
        if (footerNoteEl) footerNoteEl.textContent = lockState.message;
        if (footerIconEl) {
            footerIconEl.textContent = lockState.locked ? 'lock' : (lockState.mode === 'ADMIN_UNLOCKED' ? 'lock_open' : 'info');
            footerIconEl.className = `material-symbols-outlined text-base flex-shrink-0 ${lockState.locked ? 'text-rose-500' : (lockState.mode === 'ADMIN_UNLOCKED' ? 'text-amber-500' : 'text-primary')}`;
        }

        // 3. Enforce ReadOnly on Manual Inputs inside Form + Breakdown Modals
        const containerScopes = [
            form,
            document.getElementById('online-split-modal'),
            document.getElementById('mab-closing-modal'),
            document.getElementById('roinet-split-modal'),
            document.getElementById('cgb-split-modal'),
            document.getElementById('cash-calculator-modal'),
            document.getElementById('expense-split-modal')
        ].filter(Boolean);

        containerScopes.forEach(scope => {
            scope.querySelectorAll('input, textarea').forEach(el => {
                if (el.id === 'entry-date-picker') return;
                if (lockState.locked) {
                    if (!el.readOnly && el.dataset.autoCutoffLocked !== 'true') {
                        el.dataset.autoCutoffLocked = 'true';
                        el.readOnly = true;
                        el.classList.add('opacity-75', 'cursor-not-allowed');
                    }
                } else if (el.dataset.autoCutoffLocked === 'true') {
                    delete el.dataset.autoCutoffLocked;
                    el.readOnly = false;
                    el.classList.remove('opacity-75', 'cursor-not-allowed');
                }
            });
        });

        // Disable modal apply/save/reset buttons when locked (still allow viewing modal breakdown)
        [
            'use-online-amount-btn', 'open-mab-closing-modal-btn', 'save-mab-closing-btn',
            'use-roinet-amount-btn', 'use-cgb-amount-btn', 'modal-btn-use-cash',
            'modal-btn-reset', 'modal-calc-date-picker', 'use-expense-amount-btn'
        ].forEach(btnId => {
            const b = document.getElementById(btnId);
            if (!b) return;
            b.disabled = lockState.locked;
            b.classList.toggle('opacity-50', lockState.locked);
            b.classList.toggle('cursor-not-allowed', lockState.locked);
        });

        // 4. Verify & Submit Button States
        const vBtn = document.getElementById('verify-entry-btn');
        if (vBtn) {
            if (lockState.locked) {
                vBtn.disabled = true;
                vBtn.className = 'flex-1 sm:flex-none bg-slate-200 dark:bg-slate-800/70 text-slate-400 font-bold py-2.5 px-6 rounded-xl border border-slate-300 dark:border-white/10 cursor-not-allowed transition-all flex items-center justify-center gap-2 text-sm min-w-[150px]';
                vBtn.innerHTML = '<span id="verify-icon" class="material-symbols-outlined text-lg">fact_check</span><span id="verify-text">Verify Entry</span>';
            } else if (isVerifyingNow) {
                vBtn.disabled = true;
                vBtn.className = 'flex-1 sm:flex-none bg-amber-500/80 text-white font-bold py-2.5 px-6 rounded-xl cursor-wait transition-all flex items-center justify-center gap-2 text-sm min-w-[150px]';
                vBtn.innerHTML = '<span id="verify-icon" class="material-symbols-outlined text-lg animate-spin">sync</span><span id="verify-text">Verifying...</span>';
            } else if (verifyStage === 'AUDIT_READY') {
                vBtn.disabled = false;
                vBtn.className = 'flex-1 sm:flex-none bg-teal-600 hover:bg-teal-700 text-white font-bold py-2.5 px-6 rounded-xl shadow-md shadow-teal-600/25 ring-2 ring-teal-400/40 transition-all flex items-center justify-center gap-2 text-sm min-w-[150px] cursor-pointer';
                vBtn.title = 'Review Channel Reconciliation below, then click Verified to enable Save';
                vBtn.innerHTML = '<span id="verify-icon" class="material-symbols-outlined text-lg">check_circle</span><span id="verify-text">Verified</span>';
            } else if (verifyStage === 'CONFIRMED') {
                vBtn.disabled = true;
                vBtn.className = 'flex-1 sm:flex-none bg-emerald-600 text-white font-bold py-2.5 px-6 rounded-xl shadow-md shadow-emerald-600/20 opacity-90 cursor-default transition-all flex items-center justify-center gap-2 text-sm min-w-[150px]';
                vBtn.title = 'Confirmed & Verified';
                vBtn.innerHTML = '<span id="verify-icon" class="material-symbols-outlined text-lg">verified</span><span id="verify-text">Verified ✓</span>';
            } else {
                vBtn.disabled = false;
                vBtn.className = 'flex-1 sm:flex-none bg-amber-500 hover:bg-amber-600 text-white font-bold py-2.5 px-6 rounded-xl shadow-md shadow-amber-500/20 transition-all flex items-center justify-center gap-2 text-sm min-w-[150px] cursor-pointer';
                vBtn.innerHTML = '<span id="verify-icon" class="material-symbols-outlined text-lg">fact_check</span><span id="verify-text">Verify Entry</span>';
            }
        }
        if (submitBtn) {
            const btnIcon = existingEntryId ? 'edit_note' : 'save';
            const btnText = existingEntryId ? 'Update Entry' : 'Save Entry';
            if (lockState.locked) {
                submitBtn.disabled = true;
                submitBtn.className = 'flex-1 sm:flex-none bg-slate-300 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-bold py-2.5 px-6 rounded-xl border border-slate-300 dark:border-white/10 cursor-not-allowed transition-all flex items-center justify-center gap-2 text-sm min-w-[160px]';
                submitBtn.innerHTML = '<span id="submit-icon" class="material-symbols-outlined text-lg">lock</span><span id="submit-text">Locked (10:00 PM)</span>';
            } else if (verifyStage !== 'CONFIRMED') {
                submitBtn.disabled = true;
                submitBtn.className = 'flex-1 sm:flex-none bg-slate-300 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-bold py-2.5 px-6 rounded-xl border border-slate-300 dark:border-white/10 cursor-not-allowed transition-all flex items-center justify-center gap-2 text-sm min-w-[150px]';
                submitBtn.title = verifyStage === 'AUDIT_READY'
                    ? 'Inspect Channel Reconciliation below, then click Verified to enable Save'
                    : 'Click Verify Entry first to review Channel Reconciliation';
                submitBtn.innerHTML = `<span id="submit-icon" class="material-symbols-outlined text-lg">${btnIcon}</span><span id="submit-text">${btnText}</span>`;
            } else {
                submitBtn.disabled = false;
                submitBtn.className = 'flex-1 sm:flex-none bg-primary hover:bg-primary/90 text-white font-bold py-2.5 px-6 rounded-xl shadow-md shadow-primary/20 transition-all flex items-center justify-center gap-2 text-sm min-w-[150px] cursor-pointer';
                submitBtn.title = 'Confirmed & Verified — ready to save';
                submitBtn.innerHTML = `<span id="submit-icon" class="material-symbols-outlined text-lg">${btnIcon}</span><span id="submit-text">${btnText}</span>`;
            }
        }
    };

    window.addEventListener('appSettingsUpdated', () => {
        if (document.body.contains(form)) applyDailyRecordLockState();
    });
    const lockTickInterval = setInterval(() => {
        if (!document.body.contains(form)) {
            clearInterval(lockTickInterval);
            return;
        }
        applyDailyRecordLockState();
    }, 15000);

    const lockAutoSyncedFields = (isExisting = false) => {
        const autoSyncIds = [
            'go2sms', 'credit', 'pending', 'deposit', 'damages', 'jio', 'expense', 'capital', 'withdrawal',
            'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 
            'business_development', 'settlement_charges', 'internet_expense', 'gold_sip', 'expense_notes'
        ];
        autoSyncIds.forEach(id => {
            const input = document.getElementById(id);
            if (input) {
                input.readOnly = true;
                input.classList.add('bg-primary/5', 'dark:bg-primary/10', 'border-primary/20', 'cursor-not-allowed', 'ring-1', 'ring-primary/30', 'select-none');
                input.setAttribute('title', 'Auto synced field. Manual editing disabled.');
                input.style.paddingRight = '56px';

                const button = input.parentElement.querySelector('button');
                if (button && id !== 'expense' && id !== 'go2sms') button.style.display = 'none'; // Keep expense & CGB split buttons visible
                let hasButton = button && (id === 'expense' || id === 'go2sms');
                let rightPos = hasButton ? 'right-9' : 'right-3';
                input.style.paddingRight = hasButton ? '64px' : '40px';

                let indicator = input.parentElement.querySelector('.sync-indicator');
                if (!indicator) {
                    indicator = document.createElement('div');
                    indicator.className = `sync-indicator absolute ${rightPos} top-1/2 -translate-y-1/2 flex items-center gap-1 opacity-80 pointer-events-none select-none`;
                    indicator.innerHTML = `
                        <span class="hidden lg:inline text-[9px] font-bold text-primary uppercase px-1.5 py-0.5 bg-primary/10 rounded border border-primary/20">Sync</span>
                        <span class="material-symbols-outlined text-[13px] text-primary">sync</span>
                    `;
                    input.parentElement.appendChild(indicator);
                } else {
                    indicator.className = `sync-indicator absolute ${rightPos} top-1/2 -translate-y-1/2 flex items-center gap-1 opacity-80 pointer-events-none select-none`;
                }
                const icon = indicator.querySelector('.material-symbols-outlined');
                if (icon) {
                    if (isExisting) icon.classList.remove('animate-spin-slow');
                    else icon.classList.add('animate-spin-slow');
                }
            }
        });
    };

    const applyPendingSplitUI = (breakdown, dispatchInput = true) => {
        if (!breakdown) return;
        const daily = Number(breakdown.pending_daily || 0);
        const finance = Number(breakdown.pending_finance || 0);
        const combined = Number(breakdown.pending?.closing ?? (daily + finance));
        window._addEntryPendingSplit = { daily, finance, combined };
        const pHint = document.getElementById('pending-split-hint');
        if (pHint) {
            pHint.textContent = `Daily: ₹${Math.round(daily).toLocaleString('en-IN')} + Mobile Finance: ₹${Math.round(finance).toLocaleString('en-IN')}`;
        }
        const pInput = document.getElementById('pending');
        if (pInput) {
            pInput.value = combined;
            if (dispatchInput) pInput.dispatchEvent(new Event('input', { bubbles: true }));
        }
    };

    const setupRealTimeSync = (dateStr) => {
        if (syncListenerUnsubscribe) {
            syncListenerUnsubscribe();
            syncListenerUnsubscribe = null;
        }

        if (!dateStr) {
            return;
        }

        lockAutoSyncedFields(existingEntryId !== null);

        const txnRef = collection(db, "daily_transactions");
        const dateQueriesTxn = getPossibleDateFormats(dateStr);
        const q = query(txnRef, where("date", "in", dateQueriesTxn));

        const runSyncUpdate = async () => {
            const systemData = await fetchSystemOnline(dateStr);
            currentSystemOnline = systemData.total;
            const breakdown = systemData.breakdown;
            const pendingCredit = await updateCreditLedgerTotalPending();

            window._roinetBreakdown = breakdown;
            applyPendingSplitUI(breakdown);
            
            if (breakdown.online) {
                const expOnlineDisp = document.getElementById('expected-online-split-total-display');
                if (expOnlineDisp) {
                    expOnlineDisp.dataset.val = breakdown.online.closing;
                    expOnlineDisp.innerText = formatCurrency(breakdown.online.closing);
                    if (typeof updateOnlineSplitTotal === 'function') updateOnlineSplitTotal();
                }
            }

            // Expected Roinet Split Total
            const expectedRoinetTotal = (breakdown.roinet_1?.closing || 0) +
                (breakdown.roinet_2?.closing || 0) +
                (breakdown.airtel_1?.closing || 0) +
                (breakdown.airtel_2?.closing || 0) +
                (breakdown.spicemoney?.closing || 0) +
                (breakdown.roinet_fallback?.closing || 0);

            const expRoinetDisp = document.getElementById('expected-split-total-display');
            if (expRoinetDisp) {
                expRoinetDisp.dataset.val = expectedRoinetTotal;
                expRoinetDisp.innerText = formatCurrency(expectedRoinetTotal);
                if (typeof updateRoinetSplitTotal === 'function') updateRoinetSplitTotal();
            }

            // Expected CGB BC Split Total
            const expectedCgbTotal = (breakdown.cgb_1?.closing || 0) + (breakdown.cgb_2?.closing || 0);
            const expCgbDisp = document.getElementById('expected-cgb-split-total-display');
            if (expCgbDisp) {
                expCgbDisp.dataset.val = expectedCgbTotal;
                expCgbDisp.innerText = formatCurrency(expectedCgbTotal);
                if (typeof updateCgbSplitTotal === 'function') updateCgbSplitTotal();
            }

            ['roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'online_p1', 'online_p2', 'online_p3', 'cgb_1', 'cgb_2'].forEach(k => {
                const el = document.getElementById(`expected-${k}`);
                if (el) {
                    const expectedVal = breakdown[k]?.closing || 0;
                    el.dataset.val = expectedVal;
                    el.innerText = `Expected: ${formatCurrency(expectedVal)}`;
                }
            });

            const syncFields = {
                'credit': pendingCredit,
                'jio': breakdown.jio?.closing || 0,
                'go2sms': breakdown.crgb_bc?.closing || 0,
                'pending': breakdown.pending?.closing || 0,
                'deposit': breakdown.deposit?.closing || 0,
                'capital': breakdown.capital?.closing || 0,
                'withdrawal': breakdown.withdrawal?.closing || 0,
                'expense': breakdown.expense?.closing || 0,
                'damages': breakdown.damaged?.closing || 0,
                'personal_expense': 0,
                'salary_expense': 0,
                'electricity_expense': 0,
                'shop_rent_expense': 0,
                'business_development': 0,
                'settlement_charges': 0,
                'internet_expense': 0,
                'gold_sip': 0
            };

            if (breakdown.expenseDetails) {
                Object.keys(breakdown.expenseDetails).forEach(key => {
                    syncFields[key] = breakdown.expenseDetails[key];
                });
            }

            Object.keys(syncFields).forEach(id => {
                const input = document.getElementById(id);
                if (input) {
                    input.value = syncFields[id];
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                }
            });

            lockAutoSyncedFields(existingEntryId !== null);

            if (typeof updateExpenseSplitTotal === 'function') {
                const modalTotal = updateExpenseSplitTotal();
                const expInput = document.getElementById('expense');
                if (expInput) {
                    expInput.value = modalTotal;
                    expInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }
            if (typeof updateRealTimeTotal === 'function') updateRealTimeTotal();
        };

        const unsubTxn = onSnapshot(q, () => { runSyncUpdate(); });
        const unsubFin = onSnapshot(collection(db, 'emi_finance_accounts'), () => { runSyncUpdate(); });
        syncListenerUnsubscribe = () => {
            try { unsubTxn(); } catch {}
            try { unsubFin(); } catch {}
        };
    };

    async function checkExisting() {
        if (!datePicker) return;
        _suppressVerifyReset = true;
        try {
        verifyStage = 'NONE';
        const reconSecInit = document.getElementById('add-entry-recon-section');
        if (reconSecInit) reconSecInit.classList.add('hidden');

        // Refresh system online balance for the new date
        const systemRes = await fetchSystemOnline(datePicker.value);
        currentSystemOnline = systemRes.total;
        window._roinetBreakdown = systemRes.breakdown;
        applyPendingSplitUI(systemRes.breakdown, false);
        updateOnlineComparison();

        const entries = await loadEntries();

        // Convert YYYY-MM-DD picker value to saved format "Mar 15, 2026"
        const [yr, mo, dy] = datePicker.value.split('-');
        const selectedFormatted = new Date(yr, mo - 1, dy)
            .toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

        const existing = entries.find(e => {
            if (!e.date) return false;
            if (e.date === datePicker.value) return true; // Matches CSV "2026-03-27"
            if (e.date === selectedFormatted) return true; // Legacy "Mar 27, 2026"
            if (e.date.startsWith(datePicker.value)) return true;
            return false;
        });

        if (existing) {
            existingEntryId = existing.firebaseId || existing.id || null;
            if (formTitle) formTitle.innerText = "Edit Daily Record";
            if (formSubtitle) formSubtitle.innerText = "Modifying the record for " + datePicker.value;
            if (submitText) submitText.innerText = "Update Entry";
            if (submitIcon) submitIcon.innerText = "edit_note";

            const details = existing.details || {};
            Array.from(form.querySelectorAll('input[type="number"]')).forEach(input => {
                const fieldName = (input.id || input.name || "").toLowerCase();
                // Check both details and top-level fields (capital, expense, withdrawal)
                const val = details[fieldName] !== undefined ? details[fieldName] : (existing[fieldName] || 0);
                input.value = val;
                input.dispatchEvent(new Event('input', { bubbles: true }));
            });
            ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2', 'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
                const el = document.getElementById(id);
                if (el) {
                    el.value = details[id] !== undefined ? details[id] : '';
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                }
            });
            const notesEl = document.getElementById('expense_notes');
            if (notesEl) {
                notesEl.value = details['expense_notes'] || '';
                notesEl.dispatchEvent(new Event('input', { bubbles: true }));
            }

            lockAutoSyncedFields(true /* isExisting */);
            setupRealTimeSync(datePicker.value);
        } else {
            if (formTitle) formTitle.innerText = "New Daily Record";
            if (formSubtitle) formSubtitle.innerText = "Please fill in the performance metrics for today's business activity.";
            if (submitText) submitText.innerText = "Save Entry";
            if (submitIcon) submitIcon.innerText = "save";
            existingEntryId = null;

            // Start real-time sync for the new entry
            setupRealTimeSync(datePicker.value);

            // No data for this date â€” check if there is a local draft
            const draftStr = localStorage.getItem('add_entry_draft');
            if (draftStr) {
                const draft = JSON.parse(draftStr);
                if (draft.date === datePicker.value) {
                    // Restore draft
                    Array.from(form.querySelectorAll('input[type="number"]')).forEach(input => {
                        const fieldName = (input.id || input.name || "").toLowerCase();
                        if (draft.data[fieldName] !== undefined) {
                            input.value = draft.data[fieldName];
                            input.dispatchEvent(new Event('input', { bubbles: true }));
                        }
                    });
                    ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2', 'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
                        const el = document.getElementById(id);
                        if (el && draft.data[id] !== undefined) {
                            el.value = draft.data[id];
                            el.dispatchEvent(new Event('input', { bubbles: true }));
                        }
                    });
                    const notesEl = document.getElementById('expense_notes');
                    if (notesEl && draft.data['expense_notes'] !== undefined) {
                        notesEl.value = draft.data['expense_notes'];
                        notesEl.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                } else {
                    // Draft is for a different date, clear it
                    localStorage.removeItem('add_entry_draft');
                    Array.from(form.querySelectorAll('input[type="number"]')).forEach(input => {
                        input.value = '';
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                    });
                    ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2', 'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
                        const el = document.getElementById(id);
                        if (el) {
                            el.value = (id === 'gold_sip') ? '206' : '';
                            el.dispatchEvent(new Event('input', { bubbles: true }));
                        }
                    });
                    const notesEl = document.getElementById('expense_notes');
                    if (notesEl) { notesEl.value = ''; notesEl.dispatchEvent(new Event('input', { bubbles: true })); }
                }
            } else {
                // No data and no draft â€” clear all fields
                Array.from(form.querySelectorAll('input[type="number"]')).forEach(input => {
                    input.value = '';
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                });
                ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2', 'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
                    const el = document.getElementById(id);
                    if (el) {
                        el.value = (id === 'gold_sip') ? '206' : '';
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                });
                const notesEl = document.getElementById('expense_notes');
                if (notesEl) { notesEl.value = ''; notesEl.dispatchEvent(new Event('input', { bubbles: true })); }
            }
        }

        // --- Restore Session Data (from when user navigated away) ---
        const savedFormDataStr = sessionStorage.getItem('add_entry_form_data');
        if (savedFormDataStr) {
            try {
                const savedData = JSON.parse(savedFormDataStr);
                // Restore the date picker first (it's outside the form tag, so not captured by FormData)
                const savedDate = savedData['__entry_date__'];
                if (savedDate && datePicker && datePicker.value !== savedDate) {
                    datePicker.value = savedDate;
                    // Re-run checkExisting for the correct date but with session data â€” will be restored below
                    // We do NOT re-trigger checkExisting here to avoid infinite loop;
                    // Instead we'll override fields below after database lookup resolves.
                }
                // Apply to all inputs in the form
                Object.keys(savedData).forEach(key => {
                    if (key === '__entry_date__') return; // already handled above
                    const input = form.querySelector(`[name="${key}"]`) || document.getElementById(key);
                    if (input && savedData[key] !== undefined && savedData[key] !== '') {
                        input.value = savedData[key];
                        input.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                });
                // Remove it so it doesn't persist inappropriately
                sessionStorage.removeItem('add_entry_form_data');
            } catch (e) {
                console.error("Error restoring session data:", e);
            }
        }

        // --- Data Transfer Logic ---
        // Apply any pending transfers from Damaged Currency or Cash Calculator
        const selectedDamages = localStorage.getItem('selected_damages_transfer');
        const selectedCash = localStorage.getItem('temp_calculator_cash');

        if (selectedDamages || selectedCash) {
            if (selectedDamages) {
                const damagesInput = document.getElementById('damages');
                if (damagesInput) {
                    damagesInput.value = selectedDamages;
                    damagesInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }
            if (selectedCash) {
                const cashInput = document.getElementById('cash');
                if (cashInput) {
                    cashInput.value = selectedCash;
                    cashInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }
            // Clean up to avoid re-applying on subsequent date changes
            localStorage.removeItem('selected_credit_transfer');
            localStorage.removeItem('selected_damages_transfer');
            localStorage.removeItem('temp_calculator_cash');
        }

        applyDailyRecordLockState();
        } finally {
            _suppressVerifyReset = false;
        }
    }

    if (datePicker) {
        // Check if we have session data (returning from a calculator with a non-today date)
        const pendingSessionData = sessionStorage.getItem('add_entry_form_data');
        let initialDate = null;
        if (pendingSessionData) {
            try {
                const pd = JSON.parse(pendingSessionData);
                if (pd['__entry_date__']) initialDate = pd['__entry_date__'];
            } catch (e) { }
        }
        if (initialDate) {
            // Restore the saved date (e.g. user had selected March 29)
            datePicker.value = initialDate;
        } else {
            // Default to today
            const today = new Date();
            const yyyy = today.getFullYear();
            const mm = String(today.getMonth() + 1).padStart(2, '0');
            const dd = String(today.getDate()).padStart(2, '0');
            datePicker.value = `${yyyy}-${mm}-${dd}`;
        }

        datePicker.addEventListener('change', checkExisting);
        applyDailyRecordLockState();

        // Auto-save draft on input
        const saveDraft = () => {
            const draft = {
                date: datePicker.value,
                data: {}
            };
            Array.from(form.querySelectorAll('input[type="number"]')).forEach(input => {
                const fieldName = (input.id || input.name || "").toLowerCase();
                if (input.value !== '') {
                    draft.data[fieldName] = parseFloat(input.value);
                }
            });
            ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2', 'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
                const el = document.getElementById(id);
                if (el && el.value !== '') {
                    draft.data[id] = parseFloat(el.value);
                }
            });
            const notesEl = document.getElementById('expense_notes');
            if (notesEl && notesEl.value !== '') {
                draft.data['expense_notes'] = notesEl.value;
            }
            localStorage.setItem('add_entry_draft', JSON.stringify(draft));
        };
        form.addEventListener('input', (e) => {
            if (e.target.tagName === 'INPUT') {
                saveDraft();
            }
        });
        ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2', 'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('input', saveDraft);
        });
        const notesElForListener = document.getElementById('expense_notes');
        if (notesElForListener) notesElForListener.addEventListener('input', saveDraft);

        // Initial check
        checkExisting();

        // Real-time Total Calculation for Add Entry Form
        const updateRealTimeTotal = () => {
            const display = document.getElementById('realtime-total-display');
            if (!display) return;

            // Helper to get numeric value safely
            const v = (id) => parseFloat(document.getElementById(id)?.value) || 0;

            // Formula matches Dashboard & Txn Table Closing Balance:
            // Cash + Online + Roinet + Jio + Go2Sms + Credit + Pending + Damages - Deposit - Withdrawal
            // (Expense is already reflected in actual Cash/Online balances)
            const total = v('cash') + v('online') + v('roinet') + v('jio') + v('go2sms') + v('credit') + v('pending') + v('damages') - v('deposit') - v('withdrawal');

            display.textContent = formatCurrency(isNaN(total) ? 0 : total);
            updateOnlineComparison();
        };

        // Attach listeners to all relevant inputs for instant feedback
        const relevantIds = ['cash', 'online', 'roinet', 'jio', 'go2sms', 'credit', 'pending', 'damages', 'deposit', 'withdrawal'];
        relevantIds.forEach(id => {
            const input = document.getElementById(id);
            if (input) {
                input.addEventListener('input', updateRealTimeTotal);
            }
        });

        // Also update when the form is reset or pre-filled
        form.addEventListener('reset', () => setTimeout(updateRealTimeTotal, 0));

        // Initial call
        updateRealTimeTotal();
    }

    // --- Online Accounts Split Modal Logic ---
    const onlineSplitModal = document.getElementById('online-split-modal');
    const onlineSplitPanel = document.getElementById('online-split-panel');
    const openOnlineBtn = document.getElementById('open-online-split-btn');
    const closeOnlineBtn = document.getElementById('close-online-split-btn');
    const onlineBackdrop = document.getElementById('online-split-backdrop');
    const useOnlineBtn = document.getElementById('use-online-amount-btn');
    const onlineSplitTotalDisplay = document.getElementById('online-split-total-display');
    const onlineInput = document.getElementById('online');

    const p1Input = document.getElementById('online_p1');
    const p2Input = document.getElementById('online_p2');
    const p3Input = document.getElementById('online_p3');

    const updateIndividualDiff = (inputId) => {
        const input = document.getElementById(inputId);
        const expectedEl = document.getElementById(`expected-${inputId}`);
        const diffEl = document.getElementById(`diff-${inputId}`);
        if (input && expectedEl && diffEl && expectedEl.dataset.val !== undefined) {
            if (input.value === '') {
                diffEl.classList.add('hidden');
            } else {
                const entered = parseFloat(input.value) || 0;
                const expected = parseFloat(expectedEl.dataset.val) || 0;
                const diff = entered - expected;
                diffEl.classList.remove('hidden');
                if (diff === 0) {
                    diffEl.textContent = '₹0';
                    diffEl.className = 'text-[10px] font-bold text-slate-400';
                } else if (diff > 0) {
                    diffEl.textContent = '+' + formatCurrency(Math.abs(diff));
                    diffEl.className = 'text-[10px] font-bold text-emerald-500';
                } else {
                    diffEl.textContent = '-' + formatCurrency(Math.abs(diff));
                    diffEl.className = 'text-[10px] font-bold text-rose-500';
                }
            }
        }
    };

    const updateOnlineSplitTotal = () => {
        if (!p1Input) return 0;
        ['online_p1', 'online_p2', 'online_p3'].forEach(updateIndividualDiff);
        const p1 = parseFloat(p1Input.value) || 0;
        const p2 = parseFloat(p2Input.value) || 0;
        const p3 = parseFloat(p3Input.value) || 0;
        const total = p1 + p2 + p3;
        if (onlineSplitTotalDisplay) onlineSplitTotalDisplay.textContent = formatCurrency(total);
        
        const onlineSplitDiffDisplay = document.getElementById('online-split-diff-display');
        const expectedOnlineDisp = document.getElementById('expected-online-split-total-display');
        if (onlineSplitDiffDisplay && expectedOnlineDisp && expectedOnlineDisp.dataset.val) {
            const expected = parseFloat(expectedOnlineDisp.dataset.val) || 0;
            const diff = total - expected;
            const sign = diff > 0 ? '+' : (diff < 0 ? '-' : '');
            onlineSplitDiffDisplay.textContent = sign + formatCurrency(Math.abs(diff));
            onlineSplitDiffDisplay.className = diff > 0 ? 'text-sm font-black text-emerald-500 font-mono' : (diff < 0 ? 'text-sm font-black text-rose-500 font-mono' : 'text-sm font-black text-slate-400 font-mono');
        }
        
        return total;
    };

    if (openOnlineBtn && onlineSplitModal) {
        openOnlineBtn.addEventListener('click', () => {
            onlineSplitModal.classList.remove('hidden');
            onlineSplitModal.classList.add('flex');
            void onlineSplitModal.offsetWidth;
            onlineSplitPanel.classList.remove('scale-95', 'opacity-0');
            onlineSplitPanel.classList.add('scale-100', 'opacity-100');
            updateOnlineSplitTotal();
        });

        const closeOnlineModal = () => {
            onlineSplitPanel.classList.remove('scale-100', 'opacity-100');
            onlineSplitPanel.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                onlineSplitModal.classList.add('hidden');
                onlineSplitModal.classList.remove('flex');
            }, 300);
        };

        if (closeOnlineBtn) closeOnlineBtn.addEventListener('click', closeOnlineModal);
        if (onlineBackdrop) onlineBackdrop.addEventListener('click', closeOnlineModal);

        [p1Input, p2Input, p3Input].forEach(inp => {
            if (inp) inp.addEventListener('input', updateOnlineSplitTotal);
        });

        if (useOnlineBtn) {
                        useOnlineBtn.addEventListener('click', () => {
                const total = updateOnlineSplitTotal();
                
                // Add Validation
                const isValidate = window.getAppSetting ? window.getAppSetting('validate_online_diff', true) : (localStorage.getItem('validate_online_diff') !== 'false');
                if (isValidate) {
                    const inputs = ['online_p1', 'online_p2', 'online_p3'];
                    let hasExceeded = false;
                    for (const inputId of inputs) {
                        const input = document.getElementById(inputId);
                        const expectedEl = document.getElementById(`expected-${inputId}`);
                        if (input && input.value !== '' && expectedEl && expectedEl.dataset.val !== undefined) {
                            const entered = parseFloat(input.value) || 0;
                            const expected = parseFloat(expectedEl.dataset.val) || 0;
                            if (Math.abs(entered - expected) > getValidationLimit('online')) {
                                hasExceeded = true;
                                break;
                            }
                        }
                    }
                    if (hasExceeded) {
                        if (typeof Swal !== 'undefined') {
                            Swal.fire({
                                title: 'Validation Error',
                                text: `The difference for one of the individual Online accounts exceeds ₹${getValidationLimit('online').toLocaleString('en-IN')}. Please verify and correct your transactions on the Daily Txn page.`,
                                icon: 'error',
                                confirmButtonColor: '#e11d48'
                            });
                        } else {
                            alert(`The difference for one of the individual Online accounts exceeds ₹${getValidationLimit('online').toLocaleString('en-IN')}. Please verify and correct your transactions.`);
                        }
                        return;
                    }
                }

                if (onlineInput) {
                    onlineInput.value = total || '';
                    onlineInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
                closeOnlineModal();
            });
        }
    }

    // --- Manage MAB Closing Balances Modal (for online(parsu) auto-sum & MAB sync) ---
    const openMabBtn = document.getElementById('open-mab-closing-modal-btn');
    const mabModal = document.getElementById('mab-closing-modal');
    const mabPanel = document.getElementById('mab-closing-panel');
    const mabBackdrop = document.getElementById('mab-closing-backdrop');
    const closeMabBtn = document.getElementById('close-mab-closing-modal-btn');
    const cancelMabBtn = document.getElementById('cancel-mab-closing-btn');
    const mabDateInput = document.getElementById('mab-closing-date');
    const mabAccountsListEl = document.getElementById('mab-closing-accounts-list');
    const mabFilledCountEl = document.getElementById('mab-closing-filled-count');
    const mabExpectedDisplayEl = document.getElementById('mab-closing-expected-display');
    const mabDiffDisplayEl = document.getElementById('mab-closing-diff-display');
    const mabTotalDisplayEl = document.getElementById('mab-closing-total-display');
    const saveMabBtn = document.getElementById('save-mab-closing-btn');
    const saveMabBtnText = document.getElementById('save-mab-closing-btn-text');

    if (openMabBtn && mabModal && mabPanel && mabAccountsListEl) {
        let mabAccountsCache = [];
        let mabExistingMap = {};

        const getEffectiveMabDate = () => {
            const entryDateEl = document.getElementById('entry-date-picker');
            if (entryDateEl && /^\d{4}-\d{2}-\d{2}$/.test(entryDateEl.value || '')) {
                return entryDateEl.value;
            }
            const now = new Date();
            return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        };

        const getOtherBalanceKey = (dateStr) => `mab_other_account_${dateStr}`;

        const recalcMabClosingSum = () => {
            const inputs = Array.from(mabAccountsListEl.querySelectorAll('input[data-mab-acc-id]'));
            const otherInput = document.getElementById('mab-closing-other-account-input');
            let sum = 0;
            let filled = 0;
            inputs.forEach(inp => {
                const raw = String(inp.value ?? '').trim();
                if (raw !== '') {
                    const num = Number(raw);
                    if (Number.isFinite(num) && num >= 0) {
                        sum += num;
                    }
                    filled += 1;
                }
            });
            let hasOther = false;
            if (otherInput) {
                const otherRaw = String(otherInput.value ?? '').trim();
                if (otherRaw !== '') {
                    hasOther = true;
                    const otherNum = Number(otherRaw);
                    if (Number.isFinite(otherNum) && otherNum >= 0) {
                        sum += otherNum;
                    }
                }
            }
            const roundedSum = Math.round(sum * 100) / 100;
            if (mabFilledCountEl) {
                mabFilledCountEl.textContent = hasOther ? `${filled} / ${inputs.length} + Other` : `${filled} / ${inputs.length}`;
            }
            if (mabTotalDisplayEl) mabTotalDisplayEl.textContent = formatCurrency(roundedSum);

            const expectedP1El = document.getElementById('expected-online_p1');
            const expectedVal = expectedP1El && expectedP1El.dataset && expectedP1El.dataset.val !== undefined
                ? (parseFloat(expectedP1El.dataset.val) || 0)
                : 0;
            if (mabExpectedDisplayEl) mabExpectedDisplayEl.textContent = formatCurrency(expectedVal);
            if (mabDiffDisplayEl) {
                const diff = roundedSum - expectedVal;
                const sign = diff > 0 ? '+' : (diff < 0 ? '-' : '');
                mabDiffDisplayEl.textContent = `Diff: ${sign}${formatCurrency(Math.abs(diff))}`;
                mabDiffDisplayEl.className = diff > 0
                    ? 'font-black text-emerald-500'
                    : (diff < 0 ? 'font-black text-rose-500' : 'font-black text-slate-400');
            }
            return { sum: roundedSum, filled, totalCount: inputs.length, hasOther };
        };

        const closeMabModal = () => {
            mabPanel.classList.remove('scale-100', 'opacity-100');
            mabPanel.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                mabModal.classList.add('hidden');
                mabModal.classList.remove('flex');
            }, 250);
        };

        const renderMabAccountRows = (accounts, existingMap, dateStr) => {
            let otherSavedVal = '';
            try {
                otherSavedVal = localStorage.getItem(getOtherBalanceKey(dateStr)) || '';
            } catch (_) {}

            const accountsHtml = accounts.length
                ? accounts.map((acc, idx) => {
                    const existing = existingMap[acc.id];
                    const hasSaved = existing && existing.closingBalance !== undefined && existing.closingBalance !== null;
                    const valStr = hasSaved ? String(existing.closingBalance) : '';
                    const badgeHtml = hasSaved
                        ? `<span class="shrink-0 whitespace-nowrap text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 border border-emerald-500/20">Saved</span>`
                        : `<span class="shrink-0 whitespace-nowrap text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 border border-amber-500/20">Pending</span>`;

                    return `
                        <div class="p-2.5 sm:p-3 rounded-2xl border border-primary/15 bg-slate-50/80 dark:bg-slate-800/50 hover:border-primary/35 transition-all flex items-center justify-between gap-2.5">
                            <div class="flex items-center gap-2.5 min-w-0 flex-1">
                                ${renderBankLogoHtml(acc.bankId || acc.bankName, 'size-9', 'rounded-xl')}
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-center gap-1.5 flex-nowrap min-w-0">
                                        <span class="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 truncate">${escapeMabHtml(acc.bankName || 'Bank')}</span>
                                        ${badgeHtml}
                                    </div>
                                    <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                        ${escapeMabHtml(acc.accountHolder || '')} &bull; ${escapeMabHtml(acc.accountNumberMasked || '')}
                                    </p>
                                </div>
                            </div>
                            <div class="relative w-28 sm:w-32 shrink-0">
                                <span class="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 text-xs font-bold pointer-events-none select-none">₹</span>
                                <input
                                    type="number"
                                    step="any"
                                    min="0"
                                    data-mab-acc-id="${escapeMabHtml(acc.id)}"
                                    data-mab-idx="${idx}"
                                    value="${escapeMabHtml(valStr)}"
                                    placeholder="0.00"
                                    class="mab-closing-acc-input w-full pl-5 pr-2.5 py-1.5 rounded-xl text-sm font-bold text-right border border-primary/25 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-primary/25 focus:border-primary outline-none transition-all"
                                />
                            </div>
                        </div>
                    `;
                }).join('')
                : `
                    <div class="text-center py-6 px-4 rounded-2xl border border-dashed border-primary/25 bg-primary/5">
                        <span class="material-symbols-outlined text-3xl text-primary/60 mb-1.5">account_balance</span>
                        <p class="text-sm font-bold text-slate-700 dark:text-slate-200">No bank accounts found in Manage MAB</p>
                        <p class="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-3">Add your bank accounts in Manage MAB, or use Other Account below.</p>
                        <a href="manage-mab.html" target="_blank" rel="noopener" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold hover:bg-primary/90 transition-colors">
                            <span class="material-symbols-outlined text-sm">open_in_new</span>
                            <span>Open Manage MAB</span>
                        </a>
                    </div>
                `;

            const otherRowHtml = `
                <div class="pt-1.5 mt-1.5 border-t border-primary/15">
                    <div class="p-2.5 sm:p-3 rounded-2xl border border-indigo-400/25 bg-indigo-500/5 hover:border-indigo-400/45 transition-all flex items-center justify-between gap-2.5">
                        <div class="flex items-center gap-2.5 min-w-0 flex-1">
                            <div class="size-9 rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                                <span class="material-symbols-outlined text-lg">account_balance_wallet</span>
                            </div>
                            <div class="min-w-0 flex-1">
                                <div class="flex items-center gap-1.5 flex-nowrap min-w-0">
                                    <span class="text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 truncate">Other Account</span>
                                    <span class="shrink-0 whitespace-nowrap text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-400 border border-indigo-400/25">Sum Only</span>
                                </div>
                                <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                    Extra balance for online(parsu) sum
                                </p>
                            </div>
                        </div>
                        <div class="relative w-28 sm:w-32 shrink-0">
                            <span class="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 text-xs font-bold pointer-events-none select-none">₹</span>
                            <input
                                type="number"
                                step="any"
                                min="0"
                                id="mab-closing-other-account-input"
                                value="${escapeMabHtml(otherSavedVal)}"
                                placeholder="0.00"
                                class="w-full pl-5 pr-2.5 py-1.5 rounded-xl text-sm font-bold text-right border border-indigo-400/30 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:ring-2 focus:ring-indigo-400/25 focus:border-indigo-400 outline-none transition-all"
                            />
                        </div>
                    </div>
                </div>
            `;

            mabAccountsListEl.innerHTML = accountsHtml + otherRowHtml;

            const inputs = Array.from(mabAccountsListEl.querySelectorAll('input[data-mab-acc-id]'));
            const otherInput = document.getElementById('mab-closing-other-account-input');
            const navInputs = otherInput ? [...inputs, otherInput] : inputs;

            navInputs.forEach((inp, idx) => {
                inp.addEventListener('input', recalcMabClosingSum);
                inp.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        const next = navInputs[idx + 1];
                        if (next) {
                            next.focus();
                            next.select();
                        } else if (saveMabBtn) {
                            saveMabBtn.click();
                        }
                    }
                });
            });

            recalcMabClosingSum();
            const firstFocus = navInputs.find(i => i.value.trim() === '') || navInputs[0];
            if (firstFocus) {
                setTimeout(() => {
                    firstFocus.focus();
                    if (firstFocus.value) firstFocus.select();
                }, 80);
            }
        };

        const loadMabAccountsForModalDate = async (dateStr) => {
            mabAccountsListEl.innerHTML = `
                <div class="flex flex-col items-center justify-center py-10 text-slate-400 gap-2">
                    <span class="material-symbols-outlined text-3xl animate-spin text-primary">progress_activity</span>
                    <span class="text-xs font-semibold">Loading Manage MAB accounts...</span>
                </div>
            `;
            try {
                const [accounts, balances] = await Promise.all([
                    fetchMabAccounts(),
                    fetchMabBalancesForDate(dateStr)
                ]);
                mabAccountsCache = accounts;
                mabExistingMap = {};
                balances.forEach(b => {
                    mabExistingMap[b.accountId] = b;
                });
                renderMabAccountRows(mabAccountsCache, mabExistingMap, dateStr);
            } catch (err) {
                console.error('[MAB Closing Modal] Load failed:', err);
                mabAccountsListEl.innerHTML = `
                    <div class="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/25 text-rose-500 text-xs font-semibold text-center">
                        Failed to load Manage MAB accounts: ${escapeMabHtml(err?.message || 'Unknown error')}
                    </div>
                `;
            }
        };

        const openMabModal = () => {
            const targetDate = getEffectiveMabDate();
            if (mabDateInput) mabDateInput.value = targetDate;
            mabModal.classList.remove('hidden');
            mabModal.classList.add('flex');
            void mabModal.offsetWidth;
            mabPanel.classList.remove('scale-95', 'opacity-0');
            mabPanel.classList.add('scale-100', 'opacity-100');
            loadMabAccountsForModalDate(targetDate);
        };

        openMabBtn.addEventListener('click', openMabModal);
        if (closeMabBtn) closeMabBtn.addEventListener('click', closeMabModal);
        if (cancelMabBtn) cancelMabBtn.addEventListener('click', closeMabModal);
        if (mabBackdrop) mabBackdrop.addEventListener('click', closeMabModal);
        if (mabDateInput) {
            mabDateInput.addEventListener('change', () => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(mabDateInput.value || '')) {
                    loadMabAccountsForModalDate(mabDateInput.value);
                }
            });
        }

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !mabModal.classList.contains('hidden')) {
                e.stopPropagation();
                closeMabModal();
            }
        });

        if (saveMabBtn) {
            saveMabBtn.addEventListener('click', async () => {
                const targetDate = (mabDateInput && /^\d{4}-\d{2}-\d{2}$/.test(mabDateInput.value || ''))
                    ? mabDateInput.value
                    : getEffectiveMabDate();

                const inputs = Array.from(mabAccountsListEl.querySelectorAll('input[data-mab-acc-id]'));
                const otherInput = document.getElementById('mab-closing-other-account-input');
                if (!inputs.length && !otherInput) {
                    closeMabModal();
                    return;
                }

                const entriesToApply = [];
                let totalSum = 0;

                for (const inp of inputs) {
                    const raw = String(inp.value ?? '').trim();
                    if (raw === '') continue;
                    const val = Number(raw);
                    if (!Number.isFinite(val) || val < 0) {
                        inp.focus();
                        inp.select();
                        if (typeof Swal !== 'undefined') {
                            Swal.fire({ icon: 'warning', title: 'Invalid Balance', text: 'Please enter a valid non-negative closing balance.' });
                        } else {
                            alert('Please enter a valid non-negative closing balance.');
                        }
                        return;
                    }
                    const roundedVal = Math.round(val * 100) / 100;
                    totalSum += roundedVal;
                    const accId = inp.dataset.mabAccId;
                    const existing = mabExistingMap[accId];
                    const changed = !existing || Math.abs(Number(existing.closingBalance || 0) - roundedVal) > 0.0001;
                    entriesToApply.push({
                        accountId: accId,
                        closingBalance: roundedVal,
                        remarks: existing?.remarks || 'Updated via Add Entry (online(parsu))',
                        changed
                    });
                }

                const otherRaw = otherInput ? String(otherInput.value ?? '').trim() : '';
                let hasOther = false;
                if (otherRaw !== '') {
                    const otherVal = Number(otherRaw);
                    if (!Number.isFinite(otherVal) || otherVal < 0) {
                        otherInput.focus();
                        otherInput.select();
                        if (typeof Swal !== 'undefined') {
                            Swal.fire({ icon: 'warning', title: 'Invalid Other Balance', text: 'Please enter a valid non-negative balance in Other Account.' });
                        } else {
                            alert('Please enter a valid non-negative balance in Other Account.');
                        }
                        return;
                    }
                    hasOther = true;
                    totalSum += Math.round(otherVal * 100) / 100;
                }

                if (!entriesToApply.length && !hasOther) {
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({ icon: 'warning', title: 'No Balance Entered', text: 'Enter closing balance for at least one account.' });
                    } else {
                        alert('Enter closing balance for at least one account.');
                    }
                    return;
                }

                try {
                    if (hasOther) {
                        localStorage.setItem(getOtherBalanceKey(targetDate), String(Math.round(Number(otherRaw) * 100) / 100));
                    } else {
                        localStorage.removeItem(getOtherBalanceKey(targetDate));
                    }
                } catch (_) {}

                const toWrite = entriesToApply.filter(e => e.changed);
                saveMabBtn.disabled = true;
                if (saveMabBtnText) saveMabBtnText.textContent = toWrite.length ? 'Saving to Manage MAB...' : 'Applying...';

                try {
                    if (toWrite.length) {
                        await Promise.all(
                            toWrite.map(item => upsertMabDailyBalance({
                                accountId: item.accountId,
                                date: targetDate,
                                closingBalance: item.closingBalance,
                                remarks: item.remarks
                            }))
                        );
                        try {
                            localStorage.setItem('mab_last_sync', String(Date.now()));
                        } catch (_) {}
                    }

                    const finalTotal = Math.round(totalSum * 100) / 100;
                    if (p1Input) {
                        p1Input.value = String(finalTotal);
                        p1Input.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    updateOnlineSplitTotal();
                    closeMabModal();

                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            toast: true,
                            position: 'top-end',
                            icon: 'success',
                            title: toWrite.length
                                ? `₹${finalTotal.toLocaleString('en-IN')} added & ${toWrite.length} Manage MAB account(s) updated`
                                : `₹${finalTotal.toLocaleString('en-IN')} applied to online(parsu)`,
                            showConfirmButton: false,
                            timer: 2500
                        });
                    }
                } catch (err) {
                    console.error('[MAB Closing Modal] Save failed:', err);
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({ icon: 'error', title: 'Manage MAB Update Failed', text: err?.message || 'Could not update daily balance.' });
                    } else {
                        alert('Failed to update Manage MAB: ' + (err?.message || err));
                    }
                } finally {
                    saveMabBtn.disabled = false;
                    if (saveMabBtnText) saveMabBtnText.textContent = 'Apply Sum & Update Manage MAB';
                }
            });
        }
    }

    // --- Roinet Accounts Split Modal Logic ---
    const roinetSplitModal = document.getElementById('roinet-split-modal');
    const roinetSplitPanel = document.getElementById('roinet-split-panel');
    const openRoinetBtn = document.getElementById('open-roinet-split-btn');
    const closeRoinetBtn = document.getElementById('close-roinet-split-btn');
    const roinetBackdrop = document.getElementById('roinet-split-backdrop');
    const useRoinetBtn = document.getElementById('use-roinet-amount-btn');
    const roinetSplitTotalDisplay = document.getElementById('roinet-split-total-display');
    const roinetInput = document.getElementById('roinet');

    const r1Input = document.getElementById('roinet_1');
    const r2Input = document.getElementById('roinet_2');
    const a1Input = document.getElementById('airtel_1');
    const a2Input = document.getElementById('airtel_2');
    const sInput = document.getElementById('spicemoney');

    const updateRoinetSplitTotal = () => {
        if (!r1Input) return 0;
        ['roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney'].forEach(updateIndividualDiff);
        const total = (parseFloat(r1Input.value) || 0) +
            (parseFloat(r2Input.value) || 0) +
            (parseFloat(a1Input.value) || 0) +
            (parseFloat(a2Input.value) || 0) +
            (parseFloat(sInput.value) || 0);
        if (roinetSplitTotalDisplay) roinetSplitTotalDisplay.textContent = formatCurrency(total);
        
        const roinetSplitDiffDisplay = document.getElementById('roinet-split-diff-display');
        const expectedRoinetDisp = document.getElementById('expected-split-total-display');
        if (roinetSplitDiffDisplay && expectedRoinetDisp && expectedRoinetDisp.dataset.val) {
            const expected = parseFloat(expectedRoinetDisp.dataset.val) || 0;
            const diff = total - expected;
            const sign = diff > 0 ? '+' : (diff < 0 ? '-' : '');
            roinetSplitDiffDisplay.textContent = sign + formatCurrency(Math.abs(diff));
            roinetSplitDiffDisplay.className = diff > 0 ? 'text-sm font-black text-emerald-500 font-mono' : (diff < 0 ? 'text-sm font-black text-rose-500 font-mono' : 'text-sm font-black text-slate-400 font-mono');
        }
        
        return total;
    };

    if (openRoinetBtn && roinetSplitModal) {
        openRoinetBtn.addEventListener('click', () => {
            roinetSplitModal.classList.remove('hidden');
            roinetSplitModal.classList.add('flex');
            void roinetSplitModal.offsetWidth;
            roinetSplitPanel.classList.remove('scale-95', 'opacity-0');
            roinetSplitPanel.classList.add('scale-100', 'opacity-100');
            updateRoinetSplitTotal();
        });

        const closeRoinetModal = () => {
            roinetSplitPanel.classList.remove('scale-100', 'opacity-100');
            roinetSplitPanel.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                roinetSplitModal.classList.add('hidden');
                roinetSplitModal.classList.remove('flex');
            }, 300);
        };

        if (closeRoinetBtn) closeRoinetBtn.addEventListener('click', closeRoinetModal);
        if (roinetBackdrop) roinetBackdrop.addEventListener('click', closeRoinetModal);

        [r1Input, r2Input, a1Input, a2Input, sInput].forEach(inp => {
            if (inp) inp.addEventListener('input', updateRoinetSplitTotal);
        });

        if (useRoinetBtn) {
                        useRoinetBtn.addEventListener('click', () => {
                const total = updateRoinetSplitTotal();
                
                // Add Validation
                const isValidate = window.getAppSetting ? window.getAppSetting('validate_csp_diff', true) : (localStorage.getItem('validate_csp_diff') !== 'false');
                if (isValidate) {
                    const inputs = ['roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney'];
                    let hasExceeded = false;
                    for (const inputId of inputs) {
                        const input = document.getElementById(inputId);
                        const expectedEl = document.getElementById(`expected-${inputId}`);
                        if (input && input.value !== '' && expectedEl && expectedEl.dataset.val !== undefined) {
                            const entered = parseFloat(input.value) || 0;
                            const expected = parseFloat(expectedEl.dataset.val) || 0;
                            if (Math.abs(entered - expected) > getValidationLimit('csp')) {
                                hasExceeded = true;
                                break;
                            }
                        }
                    }
                    if (hasExceeded) {
                        if (typeof Swal !== 'undefined') {
                            Swal.fire({
                                title: 'Validation Error',
                                text: `The difference for one of the individual CSP Wallet accounts exceeds ₹${getValidationLimit('csp').toLocaleString('en-IN')}. Please verify and correct your transactions on the Daily Txn page.`,
                                icon: 'error',
                                confirmButtonColor: '#e11d48'
                            });
                        } else {
                            alert(`The difference for one of the individual CSP Wallet accounts exceeds ₹${getValidationLimit('csp').toLocaleString('en-IN')}. Please verify and correct your transactions.`);
                        }
                        return;
                    }
                }

                if (roinetInput) {
                    roinetInput.value = total || '';
                    roinetInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
                closeRoinetModal();
            });
        }
    }

    // --- CGB BC Accounts Split Modal Logic ---
    const cgbSplitModal = document.getElementById('cgb-split-modal');
    const cgbSplitPanel = document.getElementById('cgb-split-panel');
    const openCgbBtn = document.getElementById('open-cgb-split-btn');
    const closeCgbBtn = document.getElementById('close-cgb-split-btn');
    const cgbBackdrop = document.getElementById('cgb-split-backdrop');
    const useCgbBtn = document.getElementById('use-cgb-amount-btn');
    const cgbSplitTotalDisplay = document.getElementById('cgb-split-total-display');
    const cgbInput = document.getElementById('go2sms');

    const c1Input = document.getElementById('cgb_1');
    const c2Input = document.getElementById('cgb_2');

    const updateCgbSplitTotal = () => {
        if (!c1Input) return 0;
        ['cgb_1', 'cgb_2'].forEach(updateIndividualDiff);
        const total = (parseFloat(c1Input.value) || 0) + (parseFloat(c2Input.value) || 0);
        if (cgbSplitTotalDisplay) cgbSplitTotalDisplay.textContent = formatCurrency(total);
        
        const cgbSplitDiffDisplay = document.getElementById('cgb-split-diff-display');
        const expectedCgbDisp = document.getElementById('expected-cgb-split-total-display');
        if (cgbSplitDiffDisplay && expectedCgbDisp && expectedCgbDisp.dataset.val) {
            const expected = parseFloat(expectedCgbDisp.dataset.val) || 0;
            const diff = total - expected;
            const sign = diff > 0 ? '+' : (diff < 0 ? '-' : '');
            cgbSplitDiffDisplay.textContent = sign + formatCurrency(Math.abs(diff));
            cgbSplitDiffDisplay.className = diff > 0 ? 'text-sm font-black text-emerald-500 font-mono' : (diff < 0 ? 'text-sm font-black text-rose-500 font-mono' : 'text-sm font-black text-slate-400 font-mono');
        }
        return total;
    };

    if (openCgbBtn && cgbSplitModal) {
        openCgbBtn.addEventListener('click', () => {
            // Pre-fill from expected if both empty
            if ((!c1Input.value || parseFloat(c1Input.value) === 0) && (!c2Input.value || parseFloat(c2Input.value) === 0)) {
                const exp1 = parseFloat(document.getElementById('expected-cgb_1')?.dataset?.val) || 0;
                const exp2 = parseFloat(document.getElementById('expected-cgb_2')?.dataset?.val) || 0;
                if (exp1 > 0 || exp2 > 0) {
                    c1Input.value = exp1 || '';
                    c2Input.value = exp2 || '';
                }
            }
            cgbSplitModal.classList.remove('hidden');
            cgbSplitModal.classList.add('flex');
            void cgbSplitModal.offsetWidth;
            cgbSplitPanel.classList.remove('scale-95', 'opacity-0');
            cgbSplitPanel.classList.add('scale-100', 'opacity-100');
            updateCgbSplitTotal();
        });

        const closeCgbModal = () => {
            cgbSplitPanel.classList.remove('scale-100', 'opacity-100');
            cgbSplitPanel.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                cgbSplitModal.classList.add('hidden');
                cgbSplitModal.classList.remove('flex');
            }, 300);
        };

        if (closeCgbBtn) closeCgbBtn.addEventListener('click', closeCgbModal);
        if (cgbBackdrop) cgbBackdrop.addEventListener('click', closeCgbModal);

        [c1Input, c2Input].forEach(inp => {
            if (inp) inp.addEventListener('input', updateCgbSplitTotal);
        });

        if (useCgbBtn) {
            useCgbBtn.addEventListener('click', () => {
                const total = updateCgbSplitTotal();
                
                // Add Validation
                const isValidate = window.getAppSetting ? window.getAppSetting('validate_csp_diff', true) : (localStorage.getItem('validate_csp_diff') !== 'false');
                if (isValidate) {
                    const inputs = ['cgb_1', 'cgb_2'];
                    let hasExceeded = false;
                    for (const inputId of inputs) {
                        const input = document.getElementById(inputId);
                        const expectedEl = document.getElementById(`expected-${inputId}`);
                        if (input && input.value !== '' && expectedEl && expectedEl.dataset.val !== undefined) {
                            const entered = parseFloat(input.value) || 0;
                            const expected = parseFloat(expectedEl.dataset.val) || 0;
                            if (Math.abs(entered - expected) > getValidationLimit('csp')) {
                                hasExceeded = true;
                                break;
                            }
                        }
                    }
                    if (hasExceeded) {
                        if (typeof Swal !== 'undefined') {
                            Swal.fire({
                                title: 'Validation Error',
                                text: `The difference for one of the individual CGB BC accounts exceeds ₹${getValidationLimit('csp').toLocaleString('en-IN')}. Please verify and correct your transactions on the Daily Txn page.`,
                                icon: 'error',
                                confirmButtonColor: '#e11d48'
                            });
                        } else {
                            alert(`The difference for one of the individual CGB BC accounts exceeds ₹${getValidationLimit('csp').toLocaleString('en-IN')}. Please verify and correct your transactions.`);
                        }
                        return;
                    }
                }

                if (cgbInput) {
                    cgbInput.value = total || '';
                    cgbInput.dispatchEvent(new Event('input', { bubbles: true }));
                }
                closeCgbModal();
            });
        }
    }


    // --- Cash Calculator Modal Logic (inline, no page redirect) ---
    (() => {
        const cashCalcModal = document.getElementById('cash-calculator-modal');
        const cashCalcPanel = document.getElementById('cash-calculator-panel');
        const openCashCalcBtn = document.getElementById('open-cash-calculator-btn');
        const closeCashCalcBtn = document.getElementById('close-cash-calculator-btn');
        const cashCalcBackdrop = document.getElementById('cash-calculator-backdrop');
        const modalTableBody = document.getElementById('modal-cash-denomination-rows');
        const modalTotalVal = document.getElementById('modal-cash-total-val-display');
        const modalTotalNotes = document.getElementById('modal-cash-total-notes-count');
        const modalResetBtn = document.getElementById('modal-btn-reset');
        const modalUseCashBtn = document.getElementById('modal-btn-use-cash');
        const modalDatePicker = document.getElementById('modal-calc-date-picker');
        const cashInput = document.getElementById('cash');

        if (!cashCalcModal || !modalTableBody) return;

        const denominations = [500, 200, 100, 50, 20, 10, 5, 2, 1];
        let modalCurrentSystemCash = 0;

        const closeCashCalcModal = () => {
            cashCalcPanel.classList.remove('scale-100', 'opacity-100');
            cashCalcPanel.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                cashCalcModal.classList.add('hidden');
                cashCalcModal.classList.remove('flex');
            }, 300);
        };

        const openCashCalcModal = () => {
            const entryDate = document.getElementById('entry-date-picker');
            if (entryDate && entryDate.value && modalDatePicker) {
                modalDatePicker.value = entryDate.value;
            } else if (modalDatePicker && !modalDatePicker.value) {
                const today = new Date();
                modalDatePicker.value = `${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
            }
            cashCalcModal.classList.remove('hidden');
            cashCalcModal.classList.add('flex');
            void cashCalcModal.offsetWidth;
            cashCalcPanel.classList.remove('scale-95', 'opacity-0');
            cashCalcPanel.classList.add('scale-100', 'opacity-100');
            if (modalDatePicker) modalLoadForDate(modalDatePicker.value);
            applyDailyRecordLockState();
        };

        const modalUpdateSystemComparison = (physicalTotal) => {
            const sysCashEl = document.getElementById('modal-system-cash-val');
            const diffEl = document.getElementById('modal-cash-diff-val');
            if (sysCashEl) sysCashEl.innerText = formatCurrency(modalCurrentSystemCash);
            if (diffEl) {
                const diff = (physicalTotal || 0) - modalCurrentSystemCash;
                diffEl.innerText = formatCurrency(diff);
                if (Math.abs(diff) < 0.01) {
                    diffEl.className = 'font-bold italic text-white font-mono px-2 py-0.5 rounded-lg bg-black/20 border border-white/10';
                } else if (diff > 0) {
                    diffEl.className = 'font-bold italic text-emerald-300 font-mono px-2 py-0.5 rounded-lg bg-black/20 border border-white/10';
                } else {
                    diffEl.className = 'font-bold italic text-rose-300 font-mono px-2 py-0.5 rounded-lg bg-black/20 border border-white/10';
                }
            }
        };

        const modalUpdateTotals = () => {
            let grandTotal = 0;
            let totalNotes = 0;
            const counts = {};
            modalTableBody.querySelectorAll('input[data-denom]').forEach(input => {
                const denom = parseInt(input.dataset.denom);
                const count = parseInt(input.value) || 0;
                const subtotal = denom * count;
                const subtotalEl = input.closest('tr').querySelector('.modal-subtotal');
                if (subtotalEl) {
                    subtotalEl.innerText = formatCurrency(subtotal);
                    subtotalEl.classList.toggle('text-slate-400', subtotal === 0);
                    subtotalEl.classList.toggle('text-primary', subtotal > 0);
                }
                grandTotal += subtotal;
                totalNotes += count;
                counts[denom] = input.value;
            });
            if (modalTotalVal) modalTotalVal.innerText = formatCurrency(grandTotal);
            if (modalTotalNotes) modalTotalNotes.innerText = `${totalNotes} notes`;
            modalUpdateSystemComparison(grandTotal);
            localStorage.setItem('cash_calculator_counts', JSON.stringify(counts));
            if (modalDatePicker && modalDatePicker.value) saveCashCalculator(counts, modalDatePicker.value);
        };

        const modalGenerateRows = (savedCounts) => {
            modalTableBody.innerHTML = '';
            denominations.forEach(denom => {
                const tr = document.createElement('tr');
                tr.className = 'hover:bg-primary/[0.04] dark:hover:bg-primary/10 transition-all duration-300 group';
                tr.innerHTML = `
                    <td class="px-3 py-1.5">
                        <div class="flex items-center gap-2">
                            <div class="size-7 rounded-xl bg-primary/10 dark:bg-primary/20 flex items-center justify-center text-primary font-black text-xs border border-primary/20 shadow-inner group-hover:scale-105 transition-transform flex-shrink-0">₹</div>
                            <span class="text-sm font-black tracking-tight text-slate-800 dark:text-slate-100">${denom}</span>
                        </div>
                    </td>
                    <td class="px-3 py-1.5">
                        <div class="relative max-w-[110px] mx-auto">
                            <input type="number" data-denom="${denom}" value="${savedCounts[denom] || ''}"
                                class="w-full bg-slate-50 dark:bg-slate-900/90 border border-primary/20 px-3 py-1 rounded-xl text-center focus:ring-2 focus:ring-primary/30 focus:border-primary outline-none transition-all font-black text-sm text-slate-800 dark:text-slate-100 shadow-inner"
                                placeholder="0" min="0">
                        </div>
                    </td>
                    <td class="px-3 py-1.5 text-right">
                        <span class="modal-subtotal font-mono font-black text-slate-400 group-hover:text-primary transition-colors text-sm tracking-tight select-all">₹0</span>
                    </td>
                `;
                modalTableBody.appendChild(tr);
            });
            modalTableBody.removeEventListener('input', modalUpdateTotals);
            modalTableBody.addEventListener('input', modalUpdateTotals);
            modalUpdateTotals();
        };

        const modalLoadForDate = async (dateStr) => {
            modalCurrentSystemCash = await fetchSystemCashForModal(dateStr);
            let savedCounts = {};
            try { savedCounts = await loadCashCalculator(dateStr); delete savedCounts.date; } catch(e) {}
            modalGenerateRows(savedCounts);
        };

        if (openCashCalcBtn) openCashCalcBtn.addEventListener('click', openCashCalcModal);
        if (closeCashCalcBtn) closeCashCalcBtn.addEventListener('click', closeCashCalcModal);
        if (cashCalcBackdrop) cashCalcBackdrop.addEventListener('click', closeCashCalcModal);
        if (modalDatePicker) modalDatePicker.addEventListener('change', () => modalLoadForDate(modalDatePicker.value));

        if (modalResetBtn) {
            modalResetBtn.addEventListener('click', () => {
                modalTableBody.querySelectorAll('input[data-denom]').forEach(i => i.value = '');
                modalUpdateTotals();
            });
        }

        if (modalUseCashBtn) {
            modalUseCashBtn.addEventListener('click', () => {
                const totalText = modalTotalVal ? modalTotalVal.innerText.replace(/[₹,]/g, '') : '0';
                const finalAmount = parseFloat(totalText);
                if (finalAmount > 0) {
                    const isValidate = window.getAppSetting ? window.getAppSetting('validate_cash_diff', true) : (localStorage.getItem('validate_cash_diff') !== 'false');
                    if (isValidate && Math.abs(finalAmount - modalCurrentSystemCash) > getValidationLimit('cash')) {
                        if (typeof Swal !== 'undefined') {
                            Swal.fire({ title: 'Validation Error', text: `The difference between Expected Cash and your manual physical total exceeds ₹${getValidationLimit('cash').toLocaleString('en-IN')}. Please verify your Daily Txn transactions.`, icon: 'error', confirmButtonColor: '#e11d48' });
                        } else { alert(`Cash difference exceeds ₹${getValidationLimit('cash').toLocaleString('en-IN')}.`); }
                        return;
                    }
                    if (cashInput) {
                        cashInput.value = finalAmount;
                        cashInput.dispatchEvent(new Event('input', { bubbles: true }));
                    }
                    closeCashCalcModal();
                } else {
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({ icon: 'warning', title: 'Invalid Amount', text: 'Please calculate an amount greater than 0.', confirmButtonColor: '#7f13ec' });
                    } else { alert('Please calculate an amount greater than 0.'); }
                }
            });
        }

        window._openCashCalculatorModal = openCashCalcModal;
    })();

    // --- Daily Expense Split Modal Logic ---
    const expenseSplitModal = document.getElementById('expense-split-modal');
    const expenseSplitPanel = document.getElementById('expense-split-panel');
    const openExpenseBtn = document.getElementById('open-expense-split-btn');
    const closeExpenseBtn = document.getElementById('close-expense-split-btn');
    const expenseBackdrop = document.getElementById('expense-split-backdrop');
    const useExpenseBtn = document.getElementById('use-expense-amount-btn');
    const expenseSplitTotalDisplay = document.getElementById('expense-split-total-display');
    const expenseInput = document.getElementById('expense');

    const ex_p = document.getElementById('personal_expense');
    const ex_s = document.getElementById('salary_expense');
    const ex_e = document.getElementById('electricity_expense');
    const ex_r = document.getElementById('shop_rent_expense');
    const ex_b = document.getElementById('business_development');
    const ex_i = document.getElementById('internet_expense');
    const ex_st = document.getElementById('settlement_charges');

    const updateExpenseSplitTotal = () => {
        if (!ex_p) return 0;
        const total = (parseFloat(ex_p.value) || 0) +
            (parseFloat(ex_s.value) || 0) +
            (parseFloat(ex_e.value) || 0) +
            (parseFloat(ex_r.value) || 0) +
            (parseFloat(ex_b.value) || 0) +
            (parseFloat(ex_i.value) || 0) +
            (parseFloat(ex_st?.value) || 0) +
            (parseFloat(document.getElementById('gold_sip')?.value) || 0);
        if (expenseSplitTotalDisplay) expenseSplitTotalDisplay.textContent = formatCurrency(total);
        return total;
    };

    if (openExpenseBtn && expenseSplitModal) {
        openExpenseBtn.addEventListener('click', () => {
            expenseSplitModal.classList.remove('hidden');
            expenseSplitModal.classList.add('flex');
            void expenseSplitModal.offsetWidth;
            expenseSplitPanel.classList.remove('scale-95', 'opacity-0');
            expenseSplitPanel.classList.add('scale-100', 'opacity-100');
            updateExpenseSplitTotal();
        });

        const closeExpenseModal = () => {
            expenseSplitPanel.classList.remove('scale-100', 'opacity-100');
            expenseSplitPanel.classList.add('scale-95', 'opacity-0');
            setTimeout(() => {
                expenseSplitModal.classList.add('hidden');
                expenseSplitModal.classList.remove('flex');
            }, 300);
        };

        if (closeExpenseBtn) closeExpenseBtn.addEventListener('click', closeExpenseModal);
        if (expenseBackdrop) expenseBackdrop.addEventListener('click', closeExpenseModal);

        ['personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
            const inp = document.getElementById(id);
            if (inp) inp.addEventListener('input', updateExpenseSplitTotal);
        });

        if (useExpenseBtn) {
            useExpenseBtn.addEventListener('click', closeExpenseModal);
        }
    }

    // --- Verify Entry & Channel Reconciliation (Step 1 before Save/Update) ---
    const populateAddEntryReconciliation = async (dateStr, hasValidationFail = false) => {
        const v = (id) => parseFloat(document.getElementById(id)?.value) || 0;
        const manualCash = v('cash');
        const manualOnline = v('online') + v('roinet') + v('go2sms') + v('jio') + v('pending');

        const systemCash = await fetchSystemCashForModal(dateStr);
        const sysOnlineRes = await fetchSystemOnline(dateStr);
        const systemOnline = Number(sysOnlineRes?.total ?? currentSystemOnline ?? 0);

        // Compute Manual Income using exact chronological running balance up to strictly before dateStr
        const normTs = (dStr) => {
            if (!dStr) return 0;
            if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                const [y, m, d] = dStr.split('-').map(Number);
                return new Date(y, m - 1, d).getTime();
            }
            const parsed = new Date(dStr);
            return isNaN(parsed) ? 0 : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
        };
        const targetTs = normTs(dateStr);
        const allEnt = await loadEntries();
        allEnt.sort((a, b) => normTs(a.date) - normTs(b.date));
        let runningBal = 0;
        for (const e of allEnt) {
            const eTs = normTs(e.date);
            if (eTs >= targetTs) break;
            const det = e.details || {};
            const ecash = parseFloat(det.cash) || 0;
            const eon = parseFloat(det.online) || 0;
            const eroi = parseFloat(det.roinet) || 0;
            const ejio = parseFloat(det.jio) || 0;
            const ecgb = parseFloat(det.crgb_bc) || parseFloat(det.go2sms) || 0;
            const ecr = parseFloat(det.credit) || 0;
            const epen = parseFloat(det.pending) || 0;
            const edmg = parseFloat(det.damages) || 0;
            const edep = parseFloat(det.deposit) || 0;
            const etexp = parseFloat(e.expense) || 0;
            const ewit = parseFloat(det.withdrawal) || parseFloat(e.withdrawal) || 0;
            const eDisplayTotal = (ecash + eon + eroi + ejio + ecgb + ecr + epen + edmg - edep) + etexp;
            runningBal = (eDisplayTotal - etexp) - ewit;
        }
        const manualTcf = manualCash + v('online') + v('roinet') + v('jio') + v('go2sms') + v('credit') + v('pending') + v('damages') - v('deposit');
        const manualExp = v('expense');
        const manualCap = v('capital');
        const manualIncome = Math.max(0, (manualTcf + manualExp) - (runningBal + manualCap));

        // Compute System Income from today's daily_transactions (exact match with Analytics)
        let systemIncome = 0;
        let dayTxnSnap = null;
        if (dateStr) {
            const dq = getPossibleDateFormats(dateStr);
            dayTxnSnap = await getDocs(query(collection(db, 'daily_transactions'), where('date', 'in', dq)));
            dayTxnSnap.forEach(ds => {
                const t = ds.data();
                const amt = parseFloat(t.amount || 0);
                const chg = parseFloat(t.charges || 0);
                if (t.type !== 'SETTLEMENT') {
                    systemIncome += chg;
                    if (t.type === 'PROCESSING_FEE' || t.type === 'INTEREST_INCOME') {
                        systemIncome += amt;
                    }
                }
            });
        }

        const fmtINR = (val) => `₹${Math.round(val).toLocaleString('en-IN')}`;
        const fmtDiff = (diff) => `${diff > 0 ? '+' : (diff < 0 ? '-' : '')}₹${Math.round(Math.abs(diff)).toLocaleString('en-IN')}`;
        const setCardVal = (id, text, cls) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = text;
            if (cls) el.className = cls;
        };

        const cashDiff = manualCash - systemCash;
        const onlineDiff = manualOnline - systemOnline;
        const incomeDiff = manualIncome - systemIncome;
        const diffCls = (d, accent) => `text-sm sm:text-base font-black mt-0.5 truncate ${Math.abs(d) < 1 ? 'text-emerald-500' : (d > 0 ? accent : 'text-rose-500')}`;

        setCardVal('ae-recon-manual-cash', fmtINR(manualCash));
        setCardVal('ae-recon-system-cash', fmtINR(systemCash));
        setCardVal('ae-recon-diff-cash', fmtDiff(cashDiff), diffCls(cashDiff, 'text-amber-500'));

        setCardVal('ae-recon-manual-online', fmtINR(manualOnline));
        setCardVal('ae-recon-system-online', fmtINR(systemOnline));
        setCardVal('ae-recon-diff-online', fmtDiff(onlineDiff), diffCls(onlineDiff, 'text-blue-500'));

        setCardVal('ae-recon-manual-income', fmtINR(manualIncome));
        setCardVal('ae-recon-system-income', fmtINR(systemIncome));
        setCardVal('ae-recon-diff-income', fmtDiff(incomeDiff), diffCls(incomeDiff, 'text-emerald-500'));

        const badge = document.getElementById('ae-recon-status-badge');
        if (badge) {
            if (hasValidationFail) {
                badge.textContent = 'Check Discrepancy';
                badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-rose-500/15 text-rose-500 border border-rose-500/30';
            } else {
                badge.textContent = existingEntryId ? 'Verified · Ready to Update' : 'Verified · Ready to Save';
                badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30';
            }
        }
        const reconSec = document.getElementById('add-entry-recon-section');
        if (reconSec) {
            reconSec.classList.remove('hidden');
            reconSec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        return { systemCash, systemOnline, dayTxnSnap };
    };

    const runVerifyEntry = async () => {
        const lockState = window.getDailyRecordLockState ? window.getDailyRecordLockState(datePicker?.value) : { locked: false };
        if (lockState.locked) {
            applyDailyRecordLockState();
            if (typeof Swal !== 'undefined') {
                Swal.fire({ icon: 'error', title: lockState.title, text: lockState.message, confirmButtonColor: '#e11d48' });
            } else {
                alert(`${lockState.title}\n${lockState.message}`);
            }
            return false;
        }

        const inputs = Array.from(form.querySelectorAll('input[type="number"]'));
        let hasEmptyFields = false;
        inputs.forEach(input => {
            if (input.value === '') {
                input.classList.add('border-rose-500', 'ring-2', 'ring-rose-500/20');
                hasEmptyFields = true;
            } else {
                input.classList.remove('border-rose-500', 'ring-2', 'ring-rose-500/20');
            }
        });
        if (hasEmptyFields) {
            invalidateVerification();
            if (typeof Swal !== 'undefined') {
                Swal.fire({ icon: 'warning', title: 'Validation Alert', text: 'Please fill in all fields (use 0 if empty) before verifying.', confirmButtonColor: '#f59e0b' });
            } else {
                alert('Please fill in all fields (use 0 if empty) before verifying.');
            }
            return false;
        }

        isVerifyingNow = true;
        applyDailyRecordLockState();
        try {
            const dateStr = datePicker?.value || '';
            const reconInfo = await populateAddEntryReconciliation(dateStr, false);
            currentSystemOnline = reconInfo.systemOnline;

            let hasValidationError = false;
            let validationErrorMsg = '';
            const checkDifferences = (inputIds, settingKey) => {
                if (window.getAppSetting ? !window.getAppSetting(settingKey, true) : (localStorage.getItem(settingKey) === 'false')) return;
                const nameMap = {
                    'online_p1': 'Online(Parsu)', 'online_p2': 'Online(Shop)', 'online_p3': 'Online(Dalai)',
                    'roinet_1': 'Roinet(Parsu)', 'roinet_2': 'Roinet(Dalai)', 'airtel_1': 'Airtel(Parsu)',
                    'airtel_2': 'Airtel(Dalai)', 'spicemoney': 'SpiceMoney', 'cgb_1': 'CGB BC (Parsu)', 'cgb_2': 'CGB BC (Dalai)'
                };
                for (let i = 0; i < inputIds.length; i++) {
                    const inp = document.getElementById(inputIds[i]);
                    const exp = document.getElementById('expected-' + inputIds[i]);
                    if (inp && inp.value !== '' && exp && exp.dataset && exp.dataset.val != null) {
                        const entered = parseFloat(inp.value) || 0;
                        const expected = parseFloat(exp.dataset.val) || 0;
                        const diff = Math.abs(entered - expected);
                        const lim = getValidationLimit(settingKey === 'validate_online_diff' ? 'online' : 'csp');
                        if (diff > lim) {
                            hasValidationError = true;
                            const name = nameMap[inputIds[i]] || inputIds[i].replace(/_/g, ' ');
                            validationErrorMsg = `${name} individual difference is Rs ${diff.toLocaleString('en-IN')} which exceeds the Rs ${lim.toLocaleString('en-IN')} limit.`;
                            break;
                        }
                    }
                }
            };

            checkDifferences(['online_p1', 'online_p2', 'online_p3'], 'validate_online_diff');
            if (!hasValidationError) checkDifferences(['roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2'], 'validate_csp_diff');

            const checkMainDifference = (inputId, expId, name, settingKey) => {
                if (window.getAppSetting ? !window.getAppSetting(settingKey, true) : (localStorage.getItem(settingKey) === 'false')) return;
                const inp = document.getElementById(inputId);
                const exp = document.getElementById(expId);
                if (inp && inp.value !== '' && exp && exp.dataset && exp.dataset.val != null) {
                    const entered = parseFloat(inp.value) || 0;
                    const expected = parseFloat(exp.dataset.val) || 0;
                    const diff = Math.abs(entered - expected);
                    const limType = settingKey === 'validate_online_diff' ? 'online' : 'csp';
                    if (diff > getValidationLimit(limType)) {
                        hasValidationError = true;
                        validationErrorMsg = `${name} manual total and Expected ${name} difference is Rs ${diff.toLocaleString('en-IN')} which exceeds the Rs ${getValidationLimit(limType).toLocaleString('en-IN')} limit.`;
                    }
                }
            };
            if (!hasValidationError) checkMainDifference('online', 'expected-online-split-total-display', 'Online', 'validate_online_diff');
            if (!hasValidationError) checkMainDifference('roinet', 'expected-split-total-display', 'CSP Wallet', 'validate_csp_diff');
            if (!hasValidationError) checkMainDifference('go2sms', 'expected-cgb-split-total-display', 'CGB BC', 'validate_csp_diff');

            if (!hasValidationError && (window.getAppSetting ? window.getAppSetting('validate_online_diff', true) : (localStorage.getItem('validate_online_diff') !== 'false'))) {
                const v = (id) => parseFloat(document.getElementById(id)?.value) || 0;
                const manualTotal = v('online') + v('roinet') + v('jio') + v('go2sms') + v('pending');
                const diff = Math.abs(manualTotal - reconInfo.systemOnline);
                if (diff > getValidationLimit('online')) {
                    hasValidationError = true;
                    validationErrorMsg = `Overall Online Accounts (Online+CSP+Jio+CRGB+Pending) total difference is Rs ${diff.toLocaleString('en-IN')} which exceeds the Rs ${getValidationLimit('online').toLocaleString('en-IN')} limit.`;
                }
            }

            if (!hasValidationError && (window.getAppSetting ? window.getAppSetting('validate_cash_diff', true) : (localStorage.getItem('validate_cash_diff') !== 'false'))) {
                const cashVal = parseFloat(document.getElementById('cash')?.value) || 0;
                const diff = Math.abs(cashVal - reconInfo.systemCash);
                if (diff > getValidationLimit('cash')) {
                    hasValidationError = true;
                    validationErrorMsg = `Cash difference is Rs ${diff.toLocaleString('en-IN')} which exceeds the Rs ${getValidationLimit('cash').toLocaleString('en-IN')} limit.`;
                }
            }

            if (hasValidationError) {
                verifyStage = 'NONE';
                const badge = document.getElementById('ae-recon-status-badge');
                if (badge) {
                    badge.textContent = 'Check Discrepancy';
                    badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-rose-500/15 text-rose-500 border border-rose-500/30';
                }
                if (typeof Swal !== 'undefined') {
                    Swal.fire({ title: 'Verification Failed', text: validationErrorMsg + ' Please verify on the Daily Txn page first.', icon: 'error', confirmButtonColor: '#e11d48' });
                } else {
                    alert(validationErrorMsg);
                }
                return false;
            }

            const isValidateTxnsChecked = window.getAppSetting ? window.getAppSetting('validate_txns_checked', true) : (localStorage.getItem('validate_txns_checked') !== 'false');
            if (isValidateTxnsChecked && reconInfo.dayTxnSnap) {
                const uncheckedTxns = [];
                const typesToCheck = ['AEPS', 'MATM', 'DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'AADHAAR_PAY'];
                reconInfo.dayTxnSnap.forEach(docSnap => {
                    const txn = docSnap.data();
                    const txnType = (txn.type || '').toUpperCase();
                    if (typesToCheck.includes(txnType) && txn.checked !== true) {
                        uncheckedTxns.push({ type: txn.type, provider: txn.provider || 'N/A', amount: txn.amount || 0 });
                    }
                });
                if (uncheckedTxns.length > 0) {
                    verifyStage = 'NONE';
                    const badge = document.getElementById('ae-recon-status-badge');
                    if (badge) {
                        badge.textContent = 'Unchecked Txns Found';
                        badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-rose-500/15 text-rose-500 border border-rose-500/30';
                    }
                    const accentColor = localStorage.getItem('biz_accent_color') || '#7f13ec';
                    const grouped = {};
                    uncheckedTxns.forEach(t => {
                        const key = `${t.type}_${t.provider}`;
                        if (!grouped[key]) grouped[key] = { type: t.type, provider: t.provider, amount: 0, count: 0 };
                        grouped[key].amount += Number(t.amount);
                        grouped[key].count += 1;
                    });
                    const groupedList = Object.values(grouped);
                    if (typeof Swal !== 'undefined') {
                        Swal.fire({
                            title: 'Verification Alert',
                            html: `<div class="text-sm font-bold" style="color: inherit; opacity: 0.9; line-height: 1.5; margin-bottom: 12px;">Cannot verify daily record because some transactions (AEPS, MATM, Deposit, or Withdrawal) are unchecked on the Daily Txn page.</div><div class="max-h-[200px] overflow-y-auto pr-1">` +
                                groupedList.map(g => `<div class="text-xs text-left mt-1.5 border-b border-primary/10 pb-1.5 flex justify-between"><span>Type: <b style="color: ${accentColor};">${g.type}</b> (${g.provider}) x${g.count}</span> <span><b>₹${g.amount}</b></span></div>`).join('') + `</div>`,
                            icon: 'error',
                            confirmButtonColor: accentColor
                        });
                    } else {
                        alert('Cannot verify daily record because some transactions are unchecked on the Daily Txn page.');
                    }
                    return false;
                }
            }

            verifyStage = 'AUDIT_READY';
            const badge = document.getElementById('ae-recon-status-badge');
            if (badge) {
                badge.textContent = 'Audit Loaded · Click Verified';
                badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-amber-500/15 text-amber-500 border border-amber-500/30';
            }
            const fnEl = document.getElementById('entry-footer-note');
            if (fnEl) fnEl.textContent = `Review Channel Reconciliation below, then click Verified to enable ${existingEntryId ? 'Update Entry' : 'Save Entry'}.`;
            return true;
        } finally {
            isVerifyingNow = false;
            applyDailyRecordLockState();
        }
    };

    const handleVerifyButtonClick = async () => {
        if (verifyStage === 'AUDIT_READY') {
            verifyStage = 'CONFIRMED';
            const badge = document.getElementById('ae-recon-status-badge');
            if (badge) {
                badge.textContent = existingEntryId ? 'Confirmed · Ready to Update' : 'Confirmed · Ready to Save';
                badge.className = 'px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30';
            }
            const fnEl = document.getElementById('entry-footer-note');
            if (fnEl) fnEl.textContent = `Entry verified & confirmed! Click ${existingEntryId ? 'Update Entry' : 'Save Entry'} to save now.`;
            applyDailyRecordLockState();
            return;
        }
        await runVerifyEntry();
    };

    if (verifyBtn) {
        verifyBtn.addEventListener('click', handleVerifyButtonClick);
    }
    form.addEventListener('input', (ev) => {
        if (ev.target && ev.target.id !== 'entry-date-picker') invalidateVerification();
    });
    ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('input', invalidateVerification);
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const lockState = window.getDailyRecordLockState ? window.getDailyRecordLockState(datePicker?.value) : { locked: false };
        if (lockState.locked) {
            applyDailyRecordLockState();
            if (typeof Swal !== 'undefined') {
                Swal.fire({
                    icon: 'error',
                    title: lockState.title,
                    text: lockState.message,
                    confirmButtonColor: '#e11d48'
                });
            } else {
                alert(`${lockState.title}\n${lockState.message}`);
            }
            return;
        }
        if (verifyStage !== 'CONFIRMED') {
            await handleVerifyButtonClick();
            return;
        }
        // Clear the draft on successful save
        localStorage.removeItem('add_entry_draft');

        const submitBtn = form.querySelector('button[type="submit"]');
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span class="material-symbols-outlined animate-spin">sync</span> Saving...';
        }

        try {
            // Grab all inputs
            const inputs = Array.from(form.querySelectorAll('input[type="number"]'));

            // Validation: Ensure all fields are filled (even with 0)
            let hasEmptyFields = false;
            inputs.forEach(input => {
                if (input.value === '') {
                    input.classList.add('border-rose-500', 'ring-2', 'ring-rose-500/20');
                    hasEmptyFields = true;
                } else {
                    input.classList.remove('border-rose-500', 'ring-2', 'ring-rose-500/20');
                }
            });

            if (hasEmptyFields) {
                let container = document.getElementById('validation-toast-container');
                if (!container) {
                    container = document.createElement('div');
                    container.id = 'validation-toast-container';
                    container.className = 'fixed top-6 right-6 z-[9999] flex flex-col gap-2.5 pointer-events-none max-w-sm w-full px-4 sm:px-0';
                    document.body.appendChild(container);
                }
                const toast = document.createElement('div');
                toast.className = 'pointer-events-auto flex items-center gap-3.5 px-4.5 py-4 bg-rose-600/95 dark:bg-rose-500/95 backdrop-blur-xl text-white rounded-2xl shadow-2xl border border-white/20 transform translate-x-full opacity-0 transition-all duration-300 ease-out';
                toast.innerHTML = `
                    <span class="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center shrink-0 shadow-inner">
                        <span class="material-symbols-outlined text-xl font-bold">error</span>
                    </span>
                    <div class="flex flex-col leading-tight">
                        <span class="text-[10px] font-black uppercase tracking-widest text-white/80">Validation Alert</span>
                        <span class="text-sm font-bold text-white mt-0.5">Please fill in all fields. Use 0 if empty.</span>
                    </div>
                `;
                container.appendChild(toast);
                requestAnimationFrame(() => toast.classList.remove('translate-x-full', 'opacity-0'));
                setTimeout(() => {
                    toast.classList.add('opacity-0', 'scale-95');
                    setTimeout(() => toast.remove(), 300);
                }, 3500);

                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.innerHTML = '<span class="material-symbols-outlined text-lg">add_circle</span> Save Entry';
                }
                return;
            }

            // â”€â”€â”€ Transaction Checked Verification Validation â”€â”€â”€
            let hasValidationError = false;
            let validationErrorMsg = '';

            const checkDifferences = (inputIds, settingKey) => {
                if (window.getAppSetting ? !window.getAppSetting(settingKey, true) : (localStorage.getItem(settingKey) === 'false')) return;
                const nameMap = {
                    'online_p1': 'Online(Parsu)',
                    'online_p2': 'Online(Shop)',
                    'online_p3': 'Online(Dalai)',
                    'roinet_1': 'Roinet(Parsu)',
                    'roinet_2': 'Roinet(Dalai)',
                    'airtel_1': 'Airtel(Parsu)',
                    'airtel_2': 'Airtel(Dalai)',
                    'spicemoney': 'SpiceMoney',
                    'cgb_1': 'CGB BC (Parsu)',
                    'cgb_2': 'CGB BC (Dalai)'
                };
                for (let i = 0; i < inputIds.length; i++) {
                    const inp = document.getElementById(inputIds[i]);
                    const exp = document.getElementById('expected-' + inputIds[i]);
                    if (inp && inp.value !== '' && exp && exp.dataset && exp.dataset.val != null) {
                        const entered = parseFloat(inp.value) || 0;
                        const expected = parseFloat(exp.dataset.val) || 0;
                        const diff = Math.abs(entered - expected);
                        if (diff > getValidationLimit(settingKey === 'validate_online_diff' ? 'online' : 'csp')) {
                            hasValidationError = true;
                            const name = nameMap[inputIds[i]] || inputIds[i].replace(/_/g, ' ');
                            const lim = getValidationLimit(settingKey === 'validate_online_diff' ? 'online' : 'csp');
                            validationErrorMsg = name + ' individual difference is Rs ' + diff.toLocaleString('en-IN') + ' which exceeds the Rs ' + lim.toLocaleString('en-IN') + ' limit.';
                            break;
                        }
                    }
                }
            };

            checkDifferences(['online_p1', 'online_p2', 'online_p3'], 'validate_online_diff');
            if (!hasValidationError) {
                checkDifferences(['roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2'], 'validate_csp_diff');
            }

            const checkMainDifference = (inputId, expId, name, settingKey) => {
                 if (window.getAppSetting ? !window.getAppSetting(settingKey, true) : (localStorage.getItem(settingKey) === 'false')) return;
                 const inp = document.getElementById(inputId);
                 const exp = document.getElementById(expId);
                 if (inp && inp.value !== '' && exp && exp.dataset && exp.dataset.val != null) {
                        const entered = parseFloat(inp.value) || 0;
                        const expected = parseFloat(exp.dataset.val) || 0;
                        const diff = Math.abs(entered - expected);
                        const limType = settingKey === 'validate_online_diff' ? 'online' : 'csp';
                        if (diff > getValidationLimit(limType)) {
                            hasValidationError = true;
                            validationErrorMsg = name + ' manual total and Expected ' + name + ' difference is Rs ' + diff.toLocaleString('en-IN') + ' which exceeds the Rs ' + getValidationLimit(limType).toLocaleString('en-IN') + ' limit.';
                        }
                 }
            };

            if (!hasValidationError) checkMainDifference('online', 'expected-online-split-total-display', 'Online', 'validate_online_diff');
            if (!hasValidationError) checkMainDifference('roinet', 'expected-split-total-display', 'CSP Wallet', 'validate_csp_diff');
            if (!hasValidationError) checkMainDifference('go2sms', 'expected-cgb-split-total-display', 'CGB BC', 'validate_csp_diff');

            // Check TOTAL ONLINE Group Difference
            if (!hasValidationError && (window.getAppSetting ? window.getAppSetting('validate_online_diff', true) : (localStorage.getItem('validate_online_diff') !== 'false'))) {
                const v = (id) => parseFloat(document.getElementById(id)?.value) || 0;
                const manualTotal = v('online') + v('roinet') + v('jio') + v('go2sms') + v('pending');
                if (typeof currentSystemOnline !== 'undefined') {
                    const diff = Math.abs(manualTotal - currentSystemOnline);
                    if (diff > getValidationLimit('online')) {
                        hasValidationError = true;
                        validationErrorMsg = 'Overall Online Accounts (Online+CSP+Jio+CRGB+Pending) total difference is Rs ' + diff.toLocaleString('en-IN') + ' which exceeds the Rs ' + getValidationLimit('online').toLocaleString('en-IN') + ' limit.';
                    }
                }
            }

            // Check CASH Difference
            if (!hasValidationError && (window.getAppSetting ? window.getAppSetting('validate_cash_diff', true) : (localStorage.getItem('validate_cash_diff') !== 'false'))) {
                const cashInput = parseFloat(document.getElementById('cash')?.value) || 0;
                let expectedCash = 0;
                if (window._roinetBreakdown && window._roinetBreakdown.cash) {
                    expectedCash = window._roinetBreakdown.cash.closing || 0;
                    const diff = Math.abs(cashInput - expectedCash);
                    if (diff > getValidationLimit('cash')) {
                        hasValidationError = true;
                        validationErrorMsg = 'Cash difference is Rs ' + diff.toLocaleString('en-IN') + ' which exceeds the Rs ' + getValidationLimit('cash').toLocaleString('en-IN') + ' limit.';
                    }
                }
            }

            if (hasValidationError) {
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        title: 'Validation Error',
                        text: validationErrorMsg + ' Please verify on the Daily Txn page first.',
                        icon: 'error',
                        confirmButtonColor: '#e11d48'
                    });
                } else {
                    alert(validationErrorMsg);
                }
                if (submitBtn) {
                    submitBtn.disabled = false;
                    const btnIcon = existingEntryId ? 'edit_note' : 'save';
                    const btnText = existingEntryId ? 'Update Entry' : 'Save Entry';
                    submitBtn.innerHTML = `<span class="material-symbols-outlined text-lg">${btnIcon}</span> ${btnText}`;
                }
                return;
            }

            // â”€â”€â”€ Transaction Checked Verification Validation â”€â”€â”€
            const isValidateTxnsChecked = window.getAppSetting ? window.getAppSetting('validate_txns_checked', true) : (localStorage.getItem('validate_txns_checked') !== 'false');
            if (isValidateTxnsChecked) {
                const dateVal = datePicker ? datePicker.value : null;
                if (dateVal) {
                    const dateQueries = getPossibleDateFormats(dateVal);
                    const txnRef = collection(db, "daily_transactions");
                    const txnSnap = await getDocs(query(txnRef, where("date", "in", dateQueries)));
                    
                    const uncheckedTxns = [];
                    const typesToCheck = ['AEPS', 'MATM', 'DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'AADHAAR_PAY'];
                    
                    txnSnap.forEach(docSnap => {
                        const txn = docSnap.data();
                        const txnType = (txn.type || "").toUpperCase();
                        if (typesToCheck.includes(txnType) && txn.checked !== true) {
                            uncheckedTxns.push({
                                type: txn.type,
                                provider: txn.provider || 'N/A',
                                amount: txn.amount || 0
                            });
                        }
                    });
                    if (uncheckedTxns.length > 0) {
                        const accentColor = localStorage.getItem('biz_accent_color') || '#7f13ec';
                        const grouped = {};
                        uncheckedTxns.forEach(t => {
                            const key = `${t.type}_${t.provider}`;
                            if (!grouped[key]) {
                                grouped[key] = {
                                    type: t.type,
                                    provider: t.provider,
                                    amount: 0,
                                    count: 0
                                };
                            }
                            grouped[key].amount += Number(t.amount);
                            grouped[key].count += 1;
                        });
                        const groupedList = Object.values(grouped);

                        if (typeof Swal !== 'undefined') {
                            Swal.fire({
                                title: 'Validation Alert',
                                html: `<div class="text-sm font-bold" style="color: inherit; opacity: 0.9; line-height: 1.5; margin-bottom: 12px;">Cannot save daily record because some transaction types (AEPS, MATM, Deposit, or Withdrawal) are unchecked. Please verify all of them on the Daily Txn page first.</div><br><div class="max-h-[200px] overflow-y-auto pr-1">` + 
                                      groupedList.map(g => `<div class="text-xs text-left mt-1.5 border-b border-primary/10 pb-1.5 flex justify-between" style="color: inherit; opacity: 0.85;"><span>Type: <b style="color: ${accentColor};">${g.type}</b> (Provider: ${g.provider}) <span class="opacity-60 font-medium">x${g.count}</span></span> <span>Amount: <b>₹${g.amount}</b></span></div>`).join('') + `</div>`,
                                icon: 'error',
                                confirmButtonColor: accentColor
                            });
                        } else {
                            alert('Cannot save daily record because some transaction types (AEPS, MATM, Deposit, or Withdrawal) are unchecked. Please verify all of them on the Daily Txn page first.');
                        }
                        
                        if (submitBtn) {
                            submitBtn.disabled = false;
                            const btnIcon = existingEntryId ? 'edit_note' : 'save';
                            const btnText = existingEntryId ? 'Update Entry' : 'Save Entry';
                            submitBtn.innerHTML = `<span class="material-symbols-outlined text-lg">${btnIcon}</span> ${btnText}`;
                        }
                        return;
                    }
                }
            }

            let income = 0;
            let expense = 0;
            let capital = 0;
            let withdrawal = 0;
            const details = {};

            ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2', 'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
                const el = document.getElementById(id);
                if (el && parseFloat(el.value) > 0) {
                    details[id] = parseFloat(el.value);
                }
            });
            const notesElSubmit = document.getElementById('expense_notes');
            if (notesElSubmit && notesElSubmit.value.trim() !== '') {
                details['expense_notes'] = notesElSubmit.value.trim();
            }

            inputs.forEach(input => {
                const val = parseFloat(input.value) || 0;
                const fieldName = (input.id || input.name || "").toLowerCase();

                if (val > 0) {
                    details[fieldName] = val; // Store individual non-zero fields
                }

                if (fieldName === 'withdrawal') {
                    withdrawal += val;
                    // Do NOT add to expense
                } else if (fieldName === 'capital') {
                    capital += val;
                    // Do NOT add to income
                } else if (fieldName === 'deposit') {
                    // Do NOT add to income, it's a liability to be subtracted from total
                } else if (['expense', 'purchase', 'bill', 'daily expense', 'sip'].some(kw => fieldName.includes(kw))) {
                    expense += val;
                } else {
                    income += val;
                }
            });

            if (window._addEntryPendingSplit) {
                details['pending_daily'] = Number(window._addEntryPendingSplit.daily || 0);
                details['pending_finance'] = Number(window._addEntryPendingSplit.finance || 0);
            }

            let entryDate = new Date();
            if (datePicker && datePicker.value) {
                const [year, month, day] = datePicker.value.split('-');
                entryDate = new Date(year, month - 1, day);
            }

            const formattedDate = entryDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

            let totalCashFlow = (parseFloat(details['cash']) || 0) + (parseFloat(details['online']) || 0) + (parseFloat(details['roinet']) || 0) + (parseFloat(details['jio']) || 0) + (parseFloat(details['go2sms']) || 0) + (parseFloat(details['credit']) || 0) + (parseFloat(details['pending']) || 0) + (parseFloat(details['damages']) || 0) - (parseFloat(details['deposit']) || 0);

            const entry = {
                date: (datePicker && datePicker.value) ? datePicker.value : formattedDate,
                description: `Daily Summary - ${new Date().toLocaleTimeString()}`,
                category: capital > 0 ? 'Capital' : 'Operations',
                income,
                expense,
                capital,
                withdrawal,
                totalCashFlow, // New field for the requested formula
                details, // Save individual field breakdown
                net: income - expense
            };
            const payload = { ...entry };
            if (existingEntryId) {
                payload.id = existingEntryId;
            }

            await saveEntry(payload);

            // Compute Daily Partner Summary (Income, Expense, Profit, Total Txns) and send WhatsApp alerts
            let waPartnerBadgeHtml = '';
            try {
                const entryDateStr = String(payload.date || '');
                const normTsSave = (dStr) => {
                    if (!dStr) return 0;
                    if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                        const [y, m, d] = dStr.split('-').map(Number);
                        return new Date(y, m - 1, d).getTime();
                    }
                    const parsed = new Date(dStr);
                    return isNaN(parsed) ? 0 : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
                };
                const targetTsSave = normTsSave(entryDateStr);
                const allEntSave = await loadEntries();
                allEntSave.sort((a, b) => normTsSave(a.date) - normTsSave(b.date));
                let prevClosingBal = 0;
                for (const ent of allEntSave) {
                    if (normTsSave(ent.date) >= targetTsSave) break;
                    const d = ent.details || {};
                    const tcfPrev = (parseFloat(d.cash) || 0) + (parseFloat(d.online) || 0) + (parseFloat(d.roinet) || 0)
                        + (parseFloat(d.jio) || 0) + (parseFloat(d.crgb_bc) || parseFloat(d.go2sms) || 0)
                        + (parseFloat(d.credit) || 0) + (parseFloat(d.pending) || 0)
                        + (parseFloat(d.damages) || 0) - (parseFloat(d.deposit) || 0);
                    const wPrev = parseFloat(d.withdrawal) || parseFloat(ent.withdrawal) || 0;
                    prevClosingBal = tcfPrev - wPrev;
                }
                const todayInc = Math.max(0, (Number(payload.totalCashFlow || 0) + Number(payload.expense || 0)) - (prevClosingBal + Number(payload.capital || 0)));
                const todayExp = Number(payload.expense || 0);
                const todayProf = todayInc - todayExp;

                let totalTxnsCount = 0;
                let systemInc = 0;
                if (db && entryDateStr) {
                    const dqSave = getPossibleDateFormats(entryDateStr);
                    const tSnap = await getDocs(query(collection(db, 'daily_transactions'), where('date', 'in', dqSave)));
                    totalTxnsCount = tSnap.size;
                    tSnap.forEach(ds => {
                        const t = ds.data();
                        const amt = parseFloat(t.amount || 0);
                        const chg = parseFloat(t.charges || 0);
                        if (t.type !== 'SETTLEMENT') {
                            systemInc += chg;
                            if (t.type === 'PROCESSING_FEE' || t.type === 'INTEREST_INCOME') {
                                systemInc += amt;
                            }
                        }
                    });
                }
                const incomeDiff = todayInc - systemInc;

                if (typeof window.sendDailyPartnerWhatsAppReport === 'function') {
                    const waRes = await window.sendDailyPartnerWhatsAppReport({
                        date: entryDateStr,
                        manualIncome: todayInc,
                        systemIncome: systemInc,
                        incomeDiff,
                        expense: todayExp,
                        profit: todayProf,
                        totalTxns: totalTxnsCount
                    });
                    if (waRes?.sentCount > 0) {
                        const names = (waRes.results || []).filter(r => r.sent).map(r => r.name).join(' & ');
                        waPartnerBadgeHtml = `<div class="mt-3 px-4 py-2 rounded-xl bg-white/15 border border-white/25 text-xs font-bold text-white">WhatsApp sent to ${names} (Manual ₹${waRes.summary.manualIncome} · Sys ₹${waRes.summary.systemIncome} · Diff ${waRes.summary.incomeDiff} · Profit ₹${waRes.summary.profit} · Txns ${waRes.summary.totalTxns})</div>`;
                    } else if (waRes?.error && !waRes?.skipped) {
                        waPartnerBadgeHtml = `<div class="mt-3 px-4 py-2 rounded-xl bg-rose-900/40 border border-rose-200/30 text-xs font-bold text-rose-100">Partner WhatsApp failed: ${waRes.error}</div>`;
                    }
                }
            } catch (waErr) {
                console.warn('[PartnerWA] Failed:', waErr);
            }

            verifyStage = 'NONE';
            const reconSecAfter = document.getElementById('add-entry-recon-section');
            if (reconSecAfter) reconSecAfter.classList.add('hidden');
            // Success Toast
            (function showAddEntryToast() {
                let container = document.getElementById('success-toast-container');
                if (!container) {
                    container = document.createElement('div');
                    container.id = 'success-toast-container';
                    container.className = 'fixed inset-0 z-[10000] flex items-center justify-center pointer-events-none px-4';
                    document.body.appendChild(container);
                }
                const toast = document.createElement('div');
                toast.className = 'pointer-events-auto flex flex-col items-center gap-4 p-8 sm:px-12 sm:py-10 bg-emerald-500/95 dark:bg-emerald-600/95 backdrop-blur-2xl text-white rounded-[2.5rem] shadow-[0_25px_60px_-12px_rgba(16,185,129,0.6)] border border-white/20 transform scale-75 opacity-0 transition-all duration-500 ease-out';
                toast.innerHTML = `
                    <div class="w-24 h-24 rounded-full bg-white flex items-center justify-center shadow-inner shrink-0 mb-2">
                        <span class="material-symbols-outlined text-[56px] font-black text-emerald-500">task_alt</span>
                    </div>
                    <div class="flex flex-col text-center">
                        <span class="text-3xl font-black text-white tracking-wide mb-2">Entry Saved! 🎉</span>
                        <span class="text-lg font-semibold text-emerald-50 leading-snug">Your daily record has been saved<br>successfully to the ledger.</span>
                        ${waPartnerBadgeHtml}
                    </div>
                `;
                container.appendChild(toast);
                
                requestAnimationFrame(() => {
                    requestAnimationFrame(() => toast.classList.remove('scale-75', 'opacity-0'));
                });
                
                setTimeout(() => {
                    toast.classList.add('opacity-0', 'scale-90', 'translate-y-4');
                    setTimeout(() => toast.remove(), 500);
                }, 3000);
            })();
            form.reset();

            // Clear modal inputs which are outside the form
            ['online_p1', 'online_p2', 'online_p3', 'roinet_1', 'roinet_2', 'airtel_1', 'airtel_2', 'spicemoney', 'cgb_1', 'cgb_2', 'personal_expense', 'salary_expense', 'electricity_expense', 'shop_rent_expense', 'business_development', 'internet_expense', 'settlement_charges', 'gold_sip'].forEach(id => {
                const el = document.getElementById(id);
                if (el) {
                    el.value = (id === 'gold_sip') ? '206' : '';
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                }
            });
            const notesElForm = document.getElementById('expense_notes');
            if (notesElForm) {
                notesElForm.value = '';
                notesElForm.dispatchEvent(new Event('input', { bubbles: true }));
            }

            if (datePicker) {
                const today = new Date();
                const yyyy = today.getFullYear();
                const mm = String(today.getMonth() + 1).padStart(2, '0');
                const dd = String(today.getDate()).padStart(2, '0');
                datePicker.value = `${yyyy}-${mm}-${dd}`;
                // Trigger checkExisting for the new date to properly reset states like existingEntryId
                datePicker.dispatchEvent(new Event('change', { bubbles: true }));
            } else {
                existingEntryId = null;
                if (formTitle) formTitle.innerText = "New Daily Record";
                if (formSubtitle) formSubtitle.innerText = "Please fill in the performance metrics for today's business activity.";
                if (submitBtn) {
                    const iconBox = submitBtn.querySelector('.material-symbols-outlined');
                    if (iconBox) iconBox.innerText = "save";
                    // Note: submitText is handled in finally block
                }
            }
        } catch (err) {
            console.error('Error saving entry:', err);
            alert('Failed to save entry. Please try again.');
        } finally {
            applyDailyRecordLockState();
        }
    });
}

// Logic for Dashboard
async function initDashboard() {
    const dashboardHeader = document.querySelector('h3');
    const isDashboard = dashboardHeader && dashboardHeader.innerText.includes('Business Overview');
    if (!isDashboard) {
        if (dashboardUnsubscribe) {
            dashboardUnsubscribe();
            dashboardUnsubscribe = null;
        }
        return;
    }

    // Clean up previous listener to avoid duplicates
    if (dashboardUnsubscribe) dashboardUnsubscribe();

    const entryCollection = collection(db, 'entries');

    dashboardUnsubscribe = onSnapshot(entryCollection, (snapshot) => {
        const entries = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        // --- 2. All-Time & Daily Aggregation ---
        // Sort entries by date for accurate balance tracking
        const sortedEntries = entries.sort((a, b) => {
            const dateA = new Date(a.date);
            const dateB = new Date(b.date);
            return dateA - dateB;
        });

        const now = new Date();
        const currentMonth = now.getMonth();
        const currentYear = now.getFullYear();
        const currentDay = now.getDate();

        const yesterday = new Date(now);
        yesterday.setDate(yesterday.getDate() - 1);

        const lastMonthDate = new Date(currentYear, currentMonth - 1, currentDay);
        const lastMonthVal = currentMonth === 0 ? 11 : currentMonth - 1;
        const lastMonthYear = currentMonth === 0 ? currentYear - 1 : currentYear;

        // Financial Year & Quarter Setup
        const nowMonth = now.getMonth();
        const nowYear = now.getFullYear();
        const fyStartYear = nowMonth >= 3 ? nowYear : nowYear - 1;
        const yStart = new Date(fyStartYear, 3, 1); // April 1
        const yEnd = new Date(fyStartYear + 1, 2, 31); // March 31

        const currentQ = Math.floor((nowMonth >= 3 ? nowMonth - 3 : nowMonth + 9) / 3);
        const qStartMonth = currentQ * 3 + 3;
        const qStartYearVal = qStartMonth > 11 ? fyStartYear + 1 : fyStartYear;
        const qStartActual = qStartMonth > 11 ? 0 : qStartMonth;
        const qStart = new Date(qStartYearVal, qStartActual, 1);
        const qEnd = new Date(qStartYearVal, qStartActual + 3, 0);

        let allTimeIncome = 0, allTimeExpense = 0, allTimeProfit = 0;
        let totalCapital = 0, totalWithdrawal = 0;
        let todayIncome = 0, todayExpense = 0, todayProfit = 0;
        let yesterdayIncome = 0, yesterdayExpense = 0, yesterdayProfit = 0;
        let hasTodayEntry = false;
        let lastMonthTodayIncome = 0, lastMonthTodayExpense = 0;
        let currentMTDIncome = 0, currentMTDExpense = 0;
        let lastMTDIncome = 0, lastMTDExpense = 0;
        let currentFYIncome = 0, currentQIncome = 0;
        let currentFYExpense = 0, currentQExpense = 0;
        let finalRunningBalance = 0;

        // Monthly Comparison Data (1-31 days)
        const currentMonthData = new Array(31).fill(0);
        const previousMonthData = new Array(31).fill(0);

        // Cumulative Data for Charts
        const dailyData = {};
        for (let i = 29; i >= 0; i--) {
            const d = new Date(now);
            d.setDate(d.getDate() - i);
            const isoKey = new Date(d.getTime() - (d.getTimezoneOffset() * 60000)).toISOString().split('T')[0];
            dailyData[isoKey] = { income: 0, expense: 0, profit: 0, label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) };
        }

        sortedEntries.forEach((e) => {
            const entryDate = new Date(e.date);
            const eDay = entryDate.getDate();
            const eMonth = entryDate.getMonth();
            const eYear = entryDate.getFullYear();

            const details = e.details || {};
            const cash = parseFloat(details.cash) || 0;
            const online = parseFloat(details.online) || 0;
            const roinet = parseFloat(details.roinet) || 0;
            const jio = parseFloat(details.jio) || 0;
            const go2sms = parseFloat(details.go2sms) || parseFloat(details.crgb_bc) || 0;
            const credit = parseFloat(details.credit) || 0;
            const pending = parseFloat(details.pending) || 0;
            const damages = parseFloat(details.damages) || 0;
            const deposit = parseFloat(details.deposit) || 0;

            const tcf = cash + online + roinet + jio + go2sms + credit + pending + damages - deposit;
            const exp = parseFloat(e.expense) || 0;
            const cap = parseFloat(e.capital) || parseFloat(e.capitalAdd) || 0;
            const wit = parseFloat(details.withdrawal) || parseFloat(e.withdrawal) || 0;

            // Universal Gross Math Logic
            const baseOpn = (e.openingBalance !== undefined && e.openingBalance > 0) ? parseFloat(e.openingBalance) : finalRunningBalance;
            const opn = baseOpn + cap;
            const displayTotalBase = tcf + exp;
            const dailyInc = Math.max(0, displayTotalBase - opn);
            const dailyProf = dailyInc - exp;
            const netFlow = displayTotalBase - exp;
            const cls = netFlow - wit;
            finalRunningBalance = cls;

            // 1. All-Time Aggregation
            allTimeIncome += dailyInc;
            allTimeExpense += exp;
            allTimeProfit += dailyProf;
            totalCapital += cap;
            totalWithdrawal += wit;

            // 2. Today & Yesterday Comparisons
            if (eDay === currentDay && eMonth === currentMonth && eYear === currentYear) {
                todayIncome = dailyInc; todayExpense = exp; todayProfit = dailyProf;
                hasTodayEntry = true;
            } else if (eDay === yesterday.getDate() && eMonth === yesterday.getMonth() && eYear === yesterday.getFullYear()) {
                yesterdayIncome = dailyInc; yesterdayExpense = exp; yesterdayProfit = dailyProf;
            }

            // 3. MoM & MTD Analytics
            if (eDay === lastMonthDate.getDate() && eMonth === lastMonthDate.getMonth() && eYear === lastMonthDate.getFullYear()) {
                lastMonthTodayIncome += dailyInc;
                lastMonthTodayExpense += exp;
            }
            if (eMonth === currentMonth && eYear === currentYear && eDay <= currentDay) {
                currentMTDIncome += dailyInc;
                currentMTDExpense += exp;
            }
            if (eMonth === lastMonthVal && eYear === lastMonthYear && eDay <= currentDay) {
                lastMTDIncome += dailyInc;
                lastMTDExpense += exp;
            }
            if (entryDate >= yStart && entryDate <= yEnd) {
                currentFYIncome += dailyInc;
                currentFYExpense += exp;
            }
            if (entryDate >= qStart && entryDate <= qEnd) {
                currentQIncome += dailyInc;
                currentQExpense += exp;
            }

            // 4. Monthly Comparison Data (Fixed Month Days)
            if (eMonth === currentMonth && eYear === currentYear) {
                if (eDay >= 1 && eDay <= 31) currentMonthData[eDay - 1] += dailyInc;
            } else if (eMonth === lastMonthVal && eYear === lastMonthYear) {
                if (eDay >= 1 && eDay <= 31) previousMonthData[eDay - 1] += dailyInc;
            }

            // 5. Chart Data (Last 30 Days Sliding Window)
            if (dailyData[e.date]) {
                dailyData[e.date].income += dailyInc;
                dailyData[e.date].expense += exp;
                dailyData[e.date].profit += dailyProf;
            }
        });

        // --- 3. UI Update Helpers ---
        const setVal = (id, val, format = true) => {
            const el = document.getElementById(id);
            if (el) el.innerText = format ? formatCurrency(val) : val;
        };

        const updateTrend = (idVal, idIcon, current, previous) => {
            const valEl = document.getElementById(idVal);
            const iconEl = document.getElementById(idIcon);
            if (!valEl) return;
            let pct = (previous > 0) ? ((current - previous) / previous) * 100 : (current > 0 ? 100 : 0);
            const isUp = pct >= 0;
            valEl.innerHTML = `${isUp ? '+' : ''}${pct.toFixed(1)}% <span class="font-normal text-white/70 ml-1">vs yesterday</span>`;
            valEl.parentElement.classList.toggle('text-emerald-500', isUp);
            valEl.parentElement.classList.toggle('text-rose-500', !isUp);
            if (iconEl) iconEl.innerText = isUp ? 'trending_up' : 'trending_down';
        };

        // --- 4. Render Updates ---

        // Preserve actual today's value for the MoM table
        const actualTodayIncome = todayIncome;
        const actualTodayExpense = todayExpense;
        const actualTodayProfit = todayProfit;

        // Fallback to yesterday if today is not available for Top Cards
        if (!hasTodayEntry) {
            todayIncome = yesterdayIncome;
            todayExpense = yesterdayExpense;
            todayProfit = yesterdayProfit;
        }

        // Update Labels based on availability
        const todayLabel = hasTodayEntry ? "Today's" : "Yesterday's";
        const incomeLabelEl = document.getElementById('today-income-label');
        const expenseLabelEl = document.getElementById('today-expense-label');
        const profitLabelEl = document.getElementById('today-profit-label');
        if (incomeLabelEl) incomeLabelEl.innerText = todayLabel + " Income";
        if (expenseLabelEl) expenseLabelEl.innerText = todayLabel + " Expense";
        if (profitLabelEl) profitLabelEl.innerText = todayLabel + " Profit";

        // Summary Cards (All-Time)
        setVal('total-income-top', allTimeIncome);
        setVal('total-expense-top', allTimeExpense);
        setVal('total-profit-top', allTimeProfit);
        setVal('closing-balance-top', finalRunningBalance);
        setVal('total-capital-top', totalCapital);
        setVal('total-withdrawals-top', totalWithdrawal);

        // Today Detail (Uses fallback)
        setVal('today-income-top', todayIncome);
        setVal('today-expense-top', todayExpense);
        setVal('today-profit-top', todayProfit);

        // This Month Detail
        setVal('this-month-income-top', currentMTDIncome);
        setVal('this-month-expense-top', currentMTDExpense);
        setVal('this-month-profit-top', currentMTDIncome - currentMTDExpense);

        ['income', 'expense', 'profit'].forEach(type => {
            const current = type === 'income' ? currentMTDIncome : (type === 'expense' ? currentMTDExpense : (currentMTDIncome - currentMTDExpense));
            const previous = type === 'income' ? lastMTDIncome : (type === 'expense' ? lastMTDExpense : (lastMTDIncome - lastMTDExpense));
            const valEl = document.getElementById(`this-month-${type}-trend-val`);
            if (valEl) {
                let pct = (previous > 0) ? ((current - previous) / previous) * 100 : (current > 0 ? 100 : 0);
                const isUp = pct >= 0;
                valEl.innerHTML = `${isUp ? '+' : ''}${pct.toFixed(1)}% <span class="font-normal text-white/70 ml-1">vs last month</span>`;
                valEl.parentElement.classList.toggle('text-emerald-500', isUp);
                valEl.parentElement.classList.toggle('text-rose-500', !isUp);
            }
        });

        // Trends (Uses fallback if none)
        updateTrend('income-trend-val', 'income-trend-icon', todayIncome, yesterdayIncome);
        updateTrend('expense-trend-val', 'expense-trend-icon', todayExpense, yesterdayExpense);
        updateTrend('profit-trend-val', 'profit-trend-icon', todayProfit, yesterdayProfit);

        // MoM Analytics
        const setSm = (id, val, prev = null) => {
            setVal(id, val);
            if (prev !== null) {
                const pEl = document.getElementById(id.replace('today', 'last').replace('current', 'last'));
                if (pEl) pEl.innerText = `vs ${formatCurrency(prev)}`;
            }
        };
        // Use actual today values for MoM Table instead of fallback
        setSm('mom-today-income', actualTodayIncome, lastMonthTodayIncome);
        setSm('mom-today-expense', actualTodayExpense, lastMonthTodayExpense);
        setSm('mom-today-profit', actualTodayProfit, lastMonthTodayIncome - lastMonthTodayExpense);
        setSm('mtd-current-income', currentMTDIncome, lastMTDIncome);
        setSm('mtd-current-expense', currentMTDExpense, lastMTDExpense);
        setSm('mtd-current-profit', currentMTDIncome - currentMTDExpense, lastMTDIncome - lastMTDExpense);

        // Update MoM Labels with Explicit Dates
        const fmtShort = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        const mtdStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const lastMtdStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);

        const labelToday = document.getElementById('mom-today-label');
        if (labelToday) labelToday.innerText = `TODAY (${fmtShort(now).toUpperCase()}) VS LAST MONTH (${fmtShort(lastMonthDate).toUpperCase()})`;

        const labelMtd = document.getElementById('mom-mtd-label');
        if (labelMtd) labelMtd.innerText = `MTD (${fmtShort(mtdStart).toUpperCase()} - ${fmtShort(now).toUpperCase()}) VS LAST MTD (${fmtShort(lastMtdStart).toUpperCase()} - ${fmtShort(lastMonthDate).toUpperCase()})`;

        // 5. Projections - Forecast to Completion Model
        const daysPassed = now.getDate();
        const avgDaily = currentMTDIncome / (daysPassed || 1);
        const avgDailyExp = currentMTDExpense / (daysPassed || 1);

        // Month
        const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
        const daysRemainingMonth = Math.max(0, daysInMonth - daysPassed);

        // Quarter
        const nowMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const daysRemainingQ = Math.max(0, Math.round((qEnd - nowMidnight) / (1000 * 60 * 60 * 24)));

        // Year
        const daysRemainingFY = Math.max(0, Math.round((yEnd - nowMidnight) / (1000 * 60 * 60 * 24)));

        setVal('proj-monthly', currentMTDIncome + (avgDaily * daysRemainingMonth));
        setVal('proj-quarterly', currentQIncome + (avgDaily * daysRemainingQ));
        setVal('proj-yearly', currentFYIncome + (avgDaily * daysRemainingFY));

        setVal('proj-monthly-exp', currentMTDExpense + (avgDailyExp * daysRemainingMonth));
        setVal('proj-quarterly-exp', currentQExpense + (avgDailyExp * daysRemainingQ));
        setVal('proj-yearly-exp', currentFYExpense + (avgDailyExp * daysRemainingFY));

        setVal('proj-monthly-profit', (currentMTDIncome + (avgDaily * daysRemainingMonth)) - (currentMTDExpense + (avgDailyExp * daysRemainingMonth)));
        setVal('proj-quarterly-profit', (currentQIncome + (avgDaily * daysRemainingQ)) - (currentQExpense + (avgDailyExp * daysRemainingQ)));
        setVal('proj-yearly-profit', (currentFYIncome + (avgDaily * daysRemainingFY)) - (currentFYExpense + (avgDailyExp * daysRemainingFY)));


        const fmtDate = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        const mStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const mEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0);

        const setRange = (selector, s, e) => {
            document.querySelectorAll(selector).forEach(el => {
                el.innerText = `${fmtDate(s)} - ${fmtDate(e)}`;
            });
        };
        setRange('.proj-month-range-text', mStart, mEnd);
        setRange('.proj-quart-range-text', qStart, qEnd);
        setRange('.proj-year-range-text', yStart, yEnd);

        // --- 6. Charts ---
        const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
        const cIncome = '#10b981';
        const cExpense = '#f43f5e';
        const cProfit = '#0ea5e9';
        const labels = Object.values(dailyData).map(d => d.label);
        const incomeData = Object.values(dailyData).map(d => d.income);
        const expenseData = Object.values(dailyData).map(d => d.expense);
        const profitData = Object.values(dailyData).map(d => d.profit);

        // Income vs Expense
        if (incomeExpenseChart) incomeExpenseChart.destroy();
        const ieCtx = document.getElementById('incomeExpenseChart');
        if (ieCtx) {
            incomeExpenseChart = new Chart(ieCtx, {
                type: 'bar',
                data: {
                    labels: labels,
                    datasets: [
                        { label: 'Income', data: incomeData, backgroundColor: cIncome, borderRadius: 4 },
                        { label: 'Expense', data: expenseData, backgroundColor: cExpense, borderRadius: 4 }
                    ]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: {
                        legend: { display: true, position: 'top', labels: { usePointStyle: true, boxWidth: 8 } }
                    },
                    scales: {
                        y: { beginAtZero: true, grid: { display: false }, ticks: { font: { size: 10 } } },
                        x: { grid: { display: false }, ticks: { font: { size: 9 }, maxRotation: 45 } }
                    }
                }
            });
        }

        // Profit Growth
        if (profitGrowthChart) profitGrowthChart.destroy();
        const pgCtx = document.getElementById('profitGrowthChart');
        if (pgCtx) {
            profitGrowthChart = new Chart(pgCtx, {
                type: 'line',
                data: {
                    labels: labels,
                    datasets: [{
                        label: 'Net Profit',
                        data: profitData,
                        borderColor: cProfit,
                        backgroundColor: 'rgba(14, 165, 233, 0.1)',
                        fill: true,
                        tension: 0.4
                    }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: {
                        legend: { display: true, position: 'top', labels: { usePointStyle: true, boxWidth: 8 } }
                    },
                    scales: {
                        y: { beginAtZero: true, grid: { display: false }, ticks: { font: { size: 10 } } },
                        x: { grid: { display: false }, ticks: { font: { size: 9 }, maxRotation: 45 } }
                    }
                }
            });
        }

        // Income Growth
        if (incomeGrowthChart) incomeGrowthChart.destroy();
        const igCtx = document.getElementById('incomeGrowthChart');
        if (igCtx) {
            incomeGrowthChart = new Chart(igCtx, {
                type: 'line',
                data: {
                    labels: labels,
                    datasets: [{
                        label: 'Income Growth',
                        data: incomeData,
                        borderColor: cIncome,
                        backgroundColor: 'rgba(16, 185, 129, 0.1)',
                        fill: true,
                        tension: 0.4
                    }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { display: true, position: 'top', labels: { usePointStyle: true, boxWidth: 8 } } },
                    scales: {
                        y: { beginAtZero: true, grid: { display: false }, ticks: { font: { size: 10 } } },
                        x: { grid: { display: false }, ticks: { font: { size: 9 }, maxRotation: 45 } }
                    }
                }
            });
        }

        // Expense Growth
        if (expenseGrowthChart) expenseGrowthChart.destroy();
        const egCtx = document.getElementById('expenseGrowthChart');
        if (egCtx) {
            expenseGrowthChart = new Chart(egCtx, {
                type: 'line',
                data: {
                    labels: labels,
                    datasets: [{
                        label: 'Expense Growth',
                        data: expenseData,
                        borderColor: cExpense,
                        backgroundColor: 'rgba(244, 63, 94, 0.1)',
                        fill: true,
                        tension: 0.4
                    }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: { legend: { display: true, position: 'top', labels: { usePointStyle: true, boxWidth: 8 } } },
                    scales: {
                        y: { beginAtZero: true, grid: { display: false }, ticks: { font: { size: 10 } } },
                        x: { grid: { display: false }, ticks: { font: { size: 9 }, maxRotation: 45 } }
                    }
                }
            });
        }

        // Monthly Income Comparison Chart
        if (monthlyComparisonChart) monthlyComparisonChart.destroy();
        const mcCtx = document.getElementById('monthlyComparisonChart');
        if (mcCtx) {
            const daysLabels = Array.from({ length: 31 }, (_, i) => i + 1);
            monthlyComparisonChart = new Chart(mcCtx, {
                type: 'line',
                data: {
                    labels: daysLabels,
                    datasets: [
                        {
                            label: 'This Month',
                            data: currentMonthData,
                            borderColor: cIncome,
                            backgroundColor: 'rgba(16, 185, 129, 0.1)',
                            fill: true,
                            tension: 0.4
                        },
                        {
                            label: 'Previous Month',
                            data: previousMonthData,
                            borderColor: cProfit, // Using blue for previous month
                            backgroundColor: 'rgba(14, 165, 233, 0.1)',
                            fill: true,
                            tension: 0.4
                        }
                    ]
                },
                options: {
                    responsive: true, maintainAspectRatio: false,
                    plugins: {
                        legend: { display: true, position: 'top', labels: { usePointStyle: true, boxWidth: 8 } },
                        tooltip: {
                            callbacks: {
                                title: (items) => `Day ${items[0].label}`
                            }
                        }
                    },
                    scales: {
                        y: { beginAtZero: true, grid: { display: false }, ticks: { font: { size: 10 } } },
                        x: { grid: { display: false }, ticks: { font: { size: 9 } } }
                    }
                }
            });
        }

        // --- 7. Interactive Chart Dropdowns ---
        const timeframeSelect = document.getElementById('chart-timeframe-select');
        if (timeframeSelect) {
            timeframeSelect.onchange = (e) => {
                const days = parseInt(e.target.value);
                const slicedLabels = labels.slice(-days);
                const slicedIncome = incomeData.slice(-days);
                const slicedExpense = expenseData.slice(-days);
                const slicedProfit = profitData.slice(-days);

                if (incomeExpenseChart) {
                    incomeExpenseChart.data.labels = slicedLabels;
                    incomeExpenseChart.data.datasets[0].data = slicedIncome;
                    incomeExpenseChart.data.datasets[1].data = slicedExpense;
                    incomeExpenseChart.update();
                }

                if (profitGrowthChart) {
                    profitGrowthChart.data.labels = slicedLabels;
                    profitGrowthChart.data.datasets[0].data = slicedProfit;
                    profitGrowthChart.update();
                }

                if (incomeGrowthChart) {
                    incomeGrowthChart.data.labels = slicedLabels;
                    incomeGrowthChart.data.datasets[0].data = slicedIncome;
                    incomeGrowthChart.update();
                }

                if (expenseGrowthChart) {
                    expenseGrowthChart.data.labels = slicedLabels;
                    expenseGrowthChart.data.datasets[0].data = slicedExpense;
                    expenseGrowthChart.update();
                }
            };

            // Trigger it once to match current selection
            timeframeSelect.dispatchEvent(new Event('change'));
        }
    });
}

// Logic for Cash Calculator
async function initCalculator() {
    const tableBody = document.getElementById('cash-denomination-rows');
    const totalValDisplay = document.getElementById('cash-total-val-display');
    const totalNotesDisplay = document.getElementById('cash-total-notes-count');
    const btnReset = document.getElementById('btn-reset');
    const btnUseCash = document.getElementById('btn-use-cash');

    if (!tableBody) return;

    const denominations = [500, 200, 100, 50, 20, 10, 5, 2, 1];
    let calcDatePicker = null;

    const getCurrentDate = () => calcDatePicker ? calcDatePicker.value : null;

    let currentSystemCash = 0;

    const updateSystemComparison = (physicalTotal) => {
        const sysCashEl = document.getElementById('system-cash-val');
        const diffEl = document.getElementById('cash-diff-val');

        if (sysCashEl) sysCashEl.innerText = formatCurrency(currentSystemCash);

        if (diffEl) {
            const diff = (physicalTotal || 0) - currentSystemCash;
            diffEl.innerText = formatCurrency(diff);

            // Color coding
            if (Math.abs(diff) < 0.01) {
                diffEl.className = 'font-bold italic text-white';
            } else if (diff > 0) {
                diffEl.className = 'font-bold italic text-emerald-300';
            } else {
                diffEl.className = 'font-bold italic text-rose-300';
            }
        }
    };

    const fetchSystemCash = async (dateStr) => {
        try {
            const [yr, mo, dy] = dateStr.split('-');
            const current = new Date(yr, mo - 1, dy);
            const yesterday = new Date(current);
            yesterday.setDate(current.getDate() - 1);

            const y_yyyy = yesterday.getFullYear();
            const y_mm = String(yesterday.getMonth() + 1).padStart(2, '0');
            const y_dd = String(yesterday.getDate()).padStart(2, '0');
            const yesterdayDateStr = `${y_yyyy}-${y_mm}-${y_dd}`;
            const yesterdayFormatted = yesterday.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

            const entriesRef = collection(db, "entries");

            // Use 7-day lookback (same as updateDailyBalances) - find most recent entry BEFORE today
            let cashVal = 0;
            const allEntries = [...(window._entriesCache || [])];
            let foundEntry = null;

            if (allEntries.length > 0) {
                const normDate = (dStr) => {
                    if (!dStr) return 0;
                    if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                        const [y, m, d] = dStr.split('-').map(Number);
                        return new Date(y, m - 1, d).getTime();
                    }
                    const parsed = new Date(dStr);
                    return isNaN(parsed) ? 0 : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
                };
                const selectedTime = normDate(dateStr);
                allEntries.sort((a, b) => normDate(b.date) - normDate(a.date));
                foundEntry = allEntries.find(e => normDate(e.date) < selectedTime);
            }

            // Fallback: Direct Firestore query - 7 day lookback
            if (!foundEntry) {
                const yesterdayDateQueries = getPossibleDateFormats(yesterdayDateStr);
                const qEntry = query(entriesRef, where("date", "in", yesterdayDateQueries));
                const entrySnap = await getDocs(qEntry);
                if (!entrySnap.empty) {
                    foundEntry = entrySnap.docs[0].data();
                } else {
                    // Try up to 7 days back
                    let lbDate = new Date(current);
                    for (let i = 1; i <= 7; i++) {
                        lbDate.setDate(lbDate.getDate() - 1);
                        const lbStr = lbDate.getFullYear() + '-' + String(lbDate.getMonth() + 1).padStart(2, '0') + '-' + String(lbDate.getDate()).padStart(2, '0');
                        const lbQueries = getPossibleDateFormats(lbStr);
                        const lbSnap = await getDocs(query(entriesRef, where("date", "in", lbQueries)));
                        if (!lbSnap.empty) {
                            foundEntry = lbSnap.docs[0].data();
                            break;
                        }
                    }
                }
            }

            const txnRef = collection(db, "daily_transactions");

            let yesterdayWithdrawalCash = 0;
            const normDate = (dStr) => {
                if (!dStr) return 0;
                if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                    const [y, m, d] = dStr.split('-').map(Number);
                    return new Date(y, m - 1, d).getTime();
                }
                const parsed = new Date(dStr);
                return isNaN(parsed) ? 0 : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
            };
            const selectedTime = normDate(dateStr);
            const isFromJune30_2026 = selectedTime >= new Date('2026-06-30').getTime();

            if (isFromJune30_2026 && foundEntry && foundEntry.date) {
                const dateQueriesYestTxn = getPossibleDateFormats(foundEntry.date);
                const qYestTxn = query(txnRef, where("date", "in", dateQueriesYestTxn));
                const yestTxnSnap = await getDocs(qYestTxn);
                yestTxnSnap.forEach(doc => {
                    const t = doc.data();
                    if (t.type === 'SHARE_WITHDRAWN' && (t.provider || '').trim().toLowerCase() === 'cash') {
                        yesterdayWithdrawalCash += parseFloat(t.amount || 0);
                    }
                });
            }

            if (foundEntry) {
                cashVal = parseFloat(foundEntry.details?.cash || 0) - yesterdayWithdrawalCash;
            }
            const dateQueriesTxn = getPossibleDateFormats(dateStr);
            const qTxn = query(txnRef, where("date", "in", dateQueriesTxn));
            const txnSnap = await getDocs(qTxn);

            txnSnap.forEach(doc => {
                const t = doc.data();
                const amt = parseFloat(t.amount || 0);
                const chg = parseFloat(t.charges || 0);
                const provider = (t.provider || "").trim().toLowerCase();

                if (!['CSP_COMMISSION', 'CSP_SUBSCRIPTION'].includes(t.type)) {
                    if (t.chargesType !== 'Online') cashVal += chg;
                }

                if (['AEPS', 'MATM', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'ADMIN_WITHDRAWAL', 'AADHAAR_PAY'].includes(t.type)) {
                    cashVal -= amt;
                } else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'ADMIN_DEPOSIT'].includes(t.type)) {
                    cashVal += amt;
                } else if (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT', 'OPEN_ACCOUNT'].includes(t.type)) {
                    if (t.chargesType !== 'Online') cashVal += amt;
                } else if (t.type === 'JIO_RECHARGE') {
                    if (provider === 'cash') cashVal += amt;
                } else if (t.type === 'JIO_TOPUP') {
                    if (t.chargesType !== 'Online') cashVal -= chg;
                } else if (t.type === 'CREDIT_GIVEN') {
                    if (provider === 'cash') cashVal -= amt;
                } else if (t.type === 'CREDIT_RECEIVED') {
                    if (provider === 'cash') cashVal += amt;
                } else if (t.type === 'CUST_MONEY_IN') {
                    if (provider === 'cash') cashVal += amt;
                } else if (t.type === 'CUST_MONEY_OUT') {
                    if (provider === 'cash') cashVal -= amt;
                } else if (t.type === 'DAILY_EXPENSE') {
                    if (provider === 'cash') cashVal -= amt;
                } else if (t.type === 'CSP_SUBSCRIPTION') {
                    // CSP Subscription deducts from wallet (roinet/airtel/crgb) - no cash change
                    // cashVal unchanged
                } else if (t.type === 'DAMAGED_CURRENCY') {
                    cashVal -= amt;
                } else if (t.type === 'DAMAGED_RECOVERY') {
                    if (provider === 'cash') cashVal += amt;
                } else if (t.type === 'OTHER_INCOME') {
                    if (provider === 'cash') cashVal += amt;
                } else if (t.type === 'SETTLEMENT') {
                    if (t.chargesType !== 'Online') cashVal -= chg;
                } else if (t.type === 'ONLINE_WORK') {
                    if (provider === 'cash') cashVal += amt;
                } else if (t.type === 'ADD_CAPITAL') {
                    if (provider === 'cash') cashVal += amt;
                } else if (t.type === 'SHARE_WITHDRAWN') {
                    if (provider === 'cash') cashVal -= amt;
                } else if (t.type === 'CASH_WITHDRAWAL') {
                    cashVal += amt;
                } else if (t.type === 'CASH_DEPOSIT') {
                    cashVal -= amt;
                } else if (t.type === 'EMI_COLLECTION' || t.type === 'INTEREST_INCOME' || t.type === 'PROCESSING_FEE') {
                    if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) cashVal += amt;
                } else if (t.type === 'EMI_REVERSAL' || t.type === 'EMI_DISBURSEMENT') {
                    if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) cashVal -= amt;
                } else if (t.type === 'PENDING_ADD') {
                    if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) cashVal -= amt;
                } else if (t.type === 'PENDING_REMOVE') {
                    if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) cashVal += amt;
                }
            });

            return cashVal;
        } catch (e) {
            console.error("Error fetching system cash:", e);
            return 0;
        }
    };

    const updateTotals = () => {
        let grandTotal = 0;
        let totalNotes = 0;
        const counts = {};

        const inputs = tableBody.querySelectorAll('input[data-denom]');
        inputs.forEach(input => {
            const denom = parseInt(input.dataset.denom);
            const count = parseInt(input.value) || 0;
            const subtotal = denom * count;

            const subtotalEl = input.closest('tr').querySelector('.subtotal');
            if (subtotalEl) {
                subtotalEl.innerText = formatCurrency(subtotal);
                subtotalEl.classList.toggle('text-slate-400', subtotal === 0);
                subtotalEl.classList.toggle('text-primary', subtotal > 0);
            }

            grandTotal += subtotal;
            totalNotes += count;
            counts[denom] = input.value;
        });

        if (totalValDisplay) totalValDisplay.innerText = formatCurrency(grandTotal);
        if (totalNotesDisplay) totalNotesDisplay.innerText = `${totalNotes} notes total`;

        updateSystemComparison(grandTotal);

        // Save to Firestore by date
        const currentDate = getCurrentDate();
        if (currentDate) saveCashCalculator(counts, currentDate);
        localStorage.setItem('cash_calculator_counts', JSON.stringify(counts));
    };

    // --- Inject Date Picker into header ---
    const headerFlex = document.querySelector('header .flex');
    calcDatePicker = document.getElementById('calc-date-picker');
    if (!calcDatePicker && headerFlex) {
        const pickerWrapper = document.createElement('div');
        pickerWrapper.className = 'flex flex-col gap-1 w-full md:w-auto min-w-0 md:min-w-[180px]';
        pickerWrapper.innerHTML = `
            <label class="text-[10px] lg:text-xs font-bold text-slate-500 uppercase tracking-wider">Select Date</label>
            <input id="calc-date-picker" type="date"
                class="px-3 lg:px-4 py-2 lg:py-2.5 rounded-lg border border-primary/20 bg-white dark:bg-background-dark/40 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all text-xs lg:text-sm font-semibold text-slate-700 dark:text-slate-200 w-full">
        `;
        const resetBtn = headerFlex.querySelector('#btn-reset');
        if (resetBtn) headerFlex.insertBefore(pickerWrapper, resetBtn);
        else headerFlex.appendChild(pickerWrapper);
        calcDatePicker = document.getElementById('calc-date-picker');
    }

    // Determine initial date: use Add Entry session date if coming from there, else today
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const sessionData = sessionStorage.getItem('add_entry_form_data');
    let defaultDate = todayStr;
    if (sessionData) {
        try {
            const sd = JSON.parse(sessionData);
            if (sd['__entry_date__']) defaultDate = sd['__entry_date__'];
        } catch (e) { }
    }
    if (calcDatePicker) calcDatePicker.value = defaultDate;

    // Generate table rows with given counts
    const generateRows = (savedCounts) => {
        tableBody.innerHTML = '';
        denominations.forEach(denom => {
            const tr = document.createElement('tr');
            tr.className = 'hover:bg-primary/[0.04] dark:hover:bg-primary/10 transition-all duration-300 group';
            tr.innerHTML = `
                <td class="px-3 sm:px-4 py-1.5 sm:py-2">
                    <div class="flex items-center gap-2.5 sm:gap-3">
                        <div class="size-7 sm:size-8 rounded-xl bg-primary/10 dark:bg-primary/20 flex items-center justify-center text-primary font-black text-xs sm:text-sm border border-primary/20 shadow-inner group-hover:scale-105 transition-transform flex-shrink-0">₹</div>
                        <span class="text-sm sm:text-base font-black tracking-tight text-slate-800 dark:text-slate-100">${denom}</span>
                    </div>
                </td>
                <td class="px-3 sm:px-4 py-1.5 sm:py-2">
                    <div class="relative max-w-[120px] mx-auto">
                        <input type="number" data-denom="${denom}" value="${savedCounts[denom] || ''}"
                            class="w-full bg-slate-50 dark:bg-slate-900/90 border border-primary/20 px-3 py-1 sm:py-1.5 rounded-xl text-center focus:ring-2 focus:ring-primary/30 focus:border-primary outline-none transition-all font-black text-sm sm:text-base text-slate-800 dark:text-slate-100 shadow-inner" 
                            placeholder="0" min="0">
                    </div>
                </td>
                <td class="px-3 sm:px-4 py-1.5 sm:py-2 text-right">
                    <span class="subtotal font-mono font-black text-slate-400 dark:text-slate-500 group-hover:text-primary transition-colors text-sm sm:text-base tracking-tight select-all">₹0</span>
                </td>
            `;
            tableBody.appendChild(tr);
        });
    };

    // Load and render data for a specific date
    const loadForDate = async (dateStr) => {
        currentSystemCash = await fetchSystemCash(dateStr);
        let savedCounts = await loadCashCalculator(dateStr);
        delete savedCounts.date; // remove metadata field
        generateRows(savedCounts);
        // Re-attach event listener after regenerating rows
        tableBody.removeEventListener('input', updateTotals);
        tableBody.addEventListener('input', updateTotals);
        updateTotals();
    };

    // Initial load
    await loadForDate(defaultDate);

    // Date picker change
    if (calcDatePicker) {
        calcDatePicker.addEventListener('change', () => {
            loadForDate(calcDatePicker.value);
        });
    }

    if (btnReset) {
        btnReset.onclick = () => {
            tableBody.querySelectorAll('input[data-denom]').forEach(i => i.value = '');
            updateTotals();
        };
    }

    if (btnUseCash) {
                btnUseCash.onclick = () => {
            const totalText = totalValDisplay.innerText.replace(/[^0-9.-]+/g, '');
            const finalAmount = parseFloat(totalText);
            if (finalAmount > 0) {
                // Add Validation
                const isValidate = window.getAppSetting ? window.getAppSetting('validate_cash_diff', true) : (localStorage.getItem('validate_cash_diff') !== 'false');
                if (isValidate && typeof currentSystemCash !== 'undefined') {
                    if (Math.abs(finalAmount - currentSystemCash) > getValidationLimit('cash')) {
                        if (typeof Swal !== 'undefined') {
                            Swal.fire({
                                title: 'Validation Error',
                                text: `The difference between Expected Cash and your manual physical total exceeds ₹${getValidationLimit('cash').toLocaleString('en-IN')}. Please verify and correct your transactions on the Daily Txn page.`,
                                icon: 'error',
                                confirmButtonColor: '#e11d48'
                            });
                        } else {
                            alert(`The difference between Expected Cash and your manual physical total exceeds ₹${getValidationLimit('cash').toLocaleString('en-IN')}. Please verify and correct your transactions on the Daily Txn page.`);
                        }
                        return;
                    }
                }

                localStorage.setItem('temp_calculator_cash', finalAmount);
                window.location.href = 'add-entry-code.html';
            } else {
                Swal.fire({
                    icon: 'warning',
                    title: 'Invalid Amount',
                    text: 'Please calculate an amount greater than 0.',
                    confirmButtonColor: '#7f13ec'
                });
            }
        };
    }
}

// Logic for Settings Page
async function initSettings() {
    const isSettings = document.querySelector('h3') && document.querySelector('h3').innerText.includes('App Settings');
    if (!isSettings) return;

    initVillageMasterSettings().catch(err => console.error('[Settings] VillageMaster init failed:', err));

    const btnExport = document.getElementById('btn-export');
    const fileImport = document.getElementById('file-import');
    const btnImportTrigger = document.getElementById('btn-import-trigger');
    const btnClear = document.getElementById('btn-clear');

    // Export Logic
    if (btnExport) {
        btnExport.addEventListener('click', async () => {
            const entries = await loadEntries();
            const credits = await loadCredits();
            const customers = await loadCustomers();

            if (entries.length === 0 && credits.length === 0 && customers.length === 0) {
                alert('No data to export.');
                return;
            }

            const backupData = { entries, credits, customers };
            const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `bizperform_db_backup_${new Date().toISOString().split('T')[0]}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        });
    }

    // Import Trigger
    if (btnImportTrigger && fileImport) {
        btnImportTrigger.addEventListener('click', () => {
            fileImport.click();
        });

        fileImport.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = async (event) => {
                try {
                    const json = JSON.parse(event.target.result);
                    // Support both old (array of entries) and new (object with entries/credits/customers) formats
                    let dataToImport = json;
                    if (Array.isArray(json)) {
                        dataToImport = { entries: json, credits: [], customers: [] };
                    }

                    if (dataToImport.entries || dataToImport.credits || dataToImport.customers) {
                        await bulkImport(dataToImport);
                        localStorage.clear(); // Clear migration flag
                        alert('Data successfully imported to database!');
                        window.location.reload();
                    } else {
                        alert('Invalid backup file format.');
                    }
                } catch (err) {
                    console.error('Import error:', err);
                    alert('Error reading or importing the backup file.');
                }
            };
            reader.readAsText(file);
        });
    }

    // Custom Modal Elements
    const wipeConfirmModal = document.getElementById('wipe-confirm-modal');
    const wipeSuccessModal = document.getElementById('wipe-success-modal');
    const btnCancelWipe = document.getElementById('btn-cancel-wipe');
    const btnConfirmWipe = document.getElementById('btn-confirm-wipe');
    const btnCloseSuccess = document.getElementById('btn-close-success');

    // Clear Data Logic
    if (btnClear) {
        btnClear.onclick = () => {
            if (wipeConfirmModal) wipeConfirmModal.classList.remove('hidden');
        };
    }

    if (btnCancelWipe) {
        btnCancelWipe.onclick = () => {
            if (wipeConfirmModal) wipeConfirmModal.classList.add('hidden');
        };
    }

    if (btnConfirmWipe) {
        btnConfirmWipe.onclick = async () => {
            btnConfirmWipe.disabled = true;
            btnConfirmWipe.innerHTML = '<span class="material-symbols-outlined animate-spin text-sm mr-2">sync</span> Wiping...';

            try {
                const result = await clearDatabase();
                if (result && result.success) {
                    localStorage.clear();
                    if (wipeConfirmModal) wipeConfirmModal.classList.add('hidden');
                    if (wipeSuccessModal) wipeSuccessModal.classList.remove('hidden');
                } else {
                    throw new Error(result ? result.error : 'Unknown error');
                }
            } catch (err) {
                console.error('Wipe error:', err);
                alert('Error wiping database: ' + err.message);
            } finally {
                btnConfirmWipe.disabled = false;
                btnConfirmWipe.innerHTML = 'Yes, Wipe Data';
            }
        };
    }

    const btnRepair = document.getElementById('btn-repair-data');
    if (btnRepair) {
        btnRepair.onclick = async () => {
            btnRepair.disabled = true;
            btnRepair.innerHTML = '<span class="material-symbols-outlined animate-spin text-sm mr-2">sync</span> Repairing...';

            try {
                const entries = await loadEntries();
                const batch = writeBatch(db);
                let count = 0;

                entries.forEach(e => {
                    const damages = parseFloat(e.details?.damages) || 0;
                    if (damages > 0) {
                        // If damages were added to expense, fix it
                        // Logic: If expense >= damages and user reported this exact symptom
                        // We deduct damages from expense
                        const currentExpense = parseFloat(e.expense) || 0;
                        if (currentExpense >= damages) {
                            const newExpense = currentExpense - damages;
                            batch.update(doc(db, 'entries', e.id.toString()), {
                                expense: newExpense,
                                net: (parseFloat(e.income) || 0) - newExpense
                            });
                            count++;
                        }
                    }
                });

                if (count > 0) {
                    await batch.commit();
                    alert(`Successfully repaired ${count} entries! âœ…`);
                    window.location.reload();
                } else {
                    alert('No entries found that need repair.');
                }
            } catch (err) {
                console.error('Repair error:', err);
                alert('Repair failed: ' + err.message);
            } finally {
                btnRepair.disabled = false;
                btnRepair.innerHTML = 'Repair Calculations';
            }
        };
    }

    if (btnCloseSuccess) {
        btnCloseSuccess.onclick = () => {
            window.location.href = 'dashboard-code.html';
        };
    }

    // --- Bulk CSV Import Section ---
    const btnDownloadTemplate = document.getElementById('btn-download-template');
    const btnBulkImportTrigger = document.getElementById('btn-bulk-import-trigger');
    const fileBulkCsv = document.getElementById('file-bulk-csv');

    if (btnDownloadTemplate) {
        btnDownloadTemplate.addEventListener('click', () => {
            const headers = ['Date', 'Capital_Add', 'Cash', 'Online', 'Roinet', 'Jio', 'CRGB_BC', 'Credit', 'Pending', 'Damages', 'Expense', 'Withdrawal'];
            const example = ['2024-01-01', '0', '5000', '2000', '0', '0', '0', '500', '0', '0', '200', '1000'];

            const csvContent = "\ufeff" + [headers.join(','), example.join(',')].join('\n');
            const encodedUri = "data:text/csv;charset=utf-8," + encodeURIComponent(csvContent);

            const a = document.createElement('a');
            a.setAttribute("href", encodedUri);
            a.setAttribute("download", "BizPerform_Import_Template.csv");
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        });
    }

    if (btnBulkImportTrigger && fileBulkCsv) {
        btnBulkImportTrigger.addEventListener('click', () => fileBulkCsv.click());

        fileBulkCsv.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = async (event) => {
                const csvText = event.target.result;
                const lines = csvText.split(/\r?\n/).filter(line => line.trim() !== "");
                if (lines.length < 2) {
                    alert('CSV file is empty or missing data.');
                    return;
                }

                const headers = lines[0].split(',').map(h => h.trim().toLowerCase());
                const entries = [];

                // Mapping configuration
                const fieldMap = {
                    'date': 'date',
                    'capital_add': 'capitalAdd',
                    'cash': 'cash',
                    'online': 'online',
                    'roinet': 'roinet',
                    'jio': 'jio',
                    'crgb_bc': 'go2sms',
                    'credit': 'credit',
                    'pending': 'pending',
                    'damages': 'damages',
                    'expense': 'expense',
                    'withdrawal': 'withdrawal',
                    'description': 'description',
                    'category': 'category'
                };

                for (let i = 1; i < lines.length; i++) {
                    const values = lines[i].split(',').map(v => v.trim());
                    const row = {};
                    headers.forEach((h, idx) => {
                        if (fieldMap[h]) row[fieldMap[h]] = values[idx];
                    });

                    if (!row.date) continue;

                    // Standardize date into YYYY-MM-DD
                    let finalDate = row.date;
                    if (finalDate.includes('/') || finalDate.includes('-')) {
                        const sep = finalDate.includes('/') ? '/' : '-';
                        const parts = finalDate.split(sep);
                        // Case 1: YYYY-MM-DD or YYYY-M-D
                        if (parts[0].length === 4) {
                            finalDate = `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
                        }
                        // Case 2: DD-MM-YYYY or D-M-YYYY
                        else if (parts.length === 3 && parts[2].length === 4) {
                            finalDate = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
                        }
                    }

                    const details = {
                        cash: parseFloat(row.cash) || 0,
                        online: parseFloat(row.online) || 0,
                        roinet: parseFloat(row.roinet) || 0,
                        jio: parseFloat(row.jio) || 0,
                        go2sms: parseFloat(row.go2sms) || 0,
                        credit: parseFloat(row.credit) || 0,
                        pending: parseFloat(row.pending) || 0,
                        damages: parseFloat(row.damages) || 0,
                        withdrawal: parseFloat(row.withdrawal) || 0
                    };

                    const tcf = Object.values(details).reduce((a, b) => a + b, 0);
                    const capital = parseFloat(row.capitalAdd) || 0;
                    const expense = parseFloat(row.expense) || 0;
                    const withdrawal = parseFloat(row.withdrawal) || 0;

                    // Compute income and profit (Basic calculation for historical data)
                    // Note: True income calculation requires previous day closing, but we'll set raw values here.
                    // The dashboard refactored logic will re-calculate income correctly in the loop if we provide the base fields.

                    entries.push({
                        id: Date.parse(finalDate) || Date.now() + i,
                        date: finalDate,
                        capitalAdd: capital,
                        details: details,
                        totalCashFlow: tcf,
                        expense: expense,
                        withdrawal: withdrawal,
                        description: row.description || "Bulk Import",
                        category: row.category || "Historical",
                        timestamp: Date.now()
                    });
                }

                if (entries.length > 0) {
                    btnBulkImportTrigger.disabled = true;
                    btnBulkImportTrigger.innerHTML = '<span class="material-symbols-outlined animate-spin text-sm mr-2">sync</span> Importing History...';

                    try {
                        // Batch in chunks of 400 (Firestore limit is 500)
                        for (let i = 0; i < entries.length; i += 400) {
                            const chunk = entries.slice(i, i + 400);
                            const batch = writeBatch(db);
                            chunk.forEach(entry => {
                                batch.set(doc(db, 'entries', entry.id.toString()), entry, { merge: true });
                            });
                            await batch.commit();
                        }
                        alert(`Successfully imported ${entries.length} historical records! âœ…`);
                        window.location.reload();
                    } catch (err) {
                        console.error('Bulk Import Error:', err);
                        alert('Failed to import data: ' + err.message);
                    } finally {
                        btnBulkImportTrigger.disabled = false;
                        btnBulkImportTrigger.innerHTML = '<span class="material-symbols-outlined">publish</span> Upload Historical CSV';
                    }
                }
            };
            reader.readAsText(file);
        });
    }
}

// Logic for Transactions Page
async function initTransactions() {
    const tableBody = document.getElementById('transactions-table-body');
    if (!tableBody) return; // Only runs on transactions-code.html

    const entries = await loadEntries();

    // Sort by date so newest is always at top. Secondary sort by ID for same-day entries.
    entries.sort((a, b) => {
        const d1 = new Date(a.date);
        const d2 = new Date(b.date);
        if (d1.getTime() !== d2.getTime()) return d2 - d1;
        return (b.id || 0) - (a.id || 0);
    });

    if (entries.length === 0) {
        tableBody.innerHTML = `<tr><td colspan="16" class="px-6 py-8 text-center text-slate-500 bg-slate-50 dark:bg-slate-800/50">No transactions recorded yet.</td></tr>`;
        return;
    }

    // Process from oldest to newest to calculate running balances properly
    // loadEntries returns newest first, so we reverse it
    const chronological = [...entries].reverse();

    let runningBalance = 0; // Removed hardcoded base balance
    const rowList = [];

    // Iterate and build each row
    chronological.forEach((e, index) => {
        // Safety extract details
        const details = e.details || {};
        const getVal = (key) => parseFloat(details[key]) || 0;

        const capitalAdd = parseFloat(e.capital) || parseFloat(e.capitalAdd) || 0;
        const cash = getVal('cash');
        const online = getVal('online');
        const roinet = getVal('roinet');
        const jio = getVal('jio');
        const go2sms = getVal('go2sms');
        const credit = getVal('credit');
        const pending = getVal('pending');
        const damages = getVal('damages');
        const deposit = getVal('deposit');

        const income = e.income || 0;
        const expense = e.expense || 0;
        const withdrawal = getVal('withdrawal') || parseFloat(e.withdrawal) || 0;

        // CSP Ledger Logic:
        // 1. Prev Closing Balance (Carryforward or Explicit historical Opening)
        const prevCls = (e.openingBalance !== undefined && e.openingBalance > 0) ? parseFloat(e.openingBalance) : runningBalance;

        // 2. Capital Add
        const capital = capitalAdd || 0;

        // 3. Opening Balance (Display Only) = Prev Closing + Capital Add
        const opnBalance = calculateOpeningBalance(prevCls, capital);

        // 4. Base Cash Flow
        const totalCashFlow = cash + online + roinet + jio + go2sms + credit + pending + damages - deposit;

        // Universal Gross Math Logic
        const displayTotal = totalCashFlow + expense;
        const displayIncome = Math.max(0, displayTotal - opnBalance);
        const displayProfit = displayIncome - expense;
        const displayNet = displayTotal - expense;
        const displayCls = displayNet - withdrawal;

        // Carryforward for NEXT day uses true closing
        runningBalance = displayCls;

        // Display values for the table template
        const displayPrevCls = prevCls;
        const displayCap = capital;
        const displayOpn = opnBalance;

        const dailyTotal = income; // Keep legacy variable names if used below, but update logic constants

        // Formatting helper
        const f = (num) => num === 0 ? `<span class="text-slate-300 dark:text-slate-600">0</span>` : formatCurrency(num);
        const fDate = (dString) => {
            const d = new Date(dString);
            return isNaN(d) ? dString : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).replace(/ /g, '-');
        };

        rowList.push(`
            <tr class="hover:bg-slate-50/50 dark:hover:bg-slate-800/20 transition-colors border-b border-slate-200 dark:border-slate-700/50 text-[10px]">
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-bold bg-slate-100/50 dark:bg-slate-800/50">#ID#</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-medium whitespace-nowrap">${fDate(e.date)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono italic text-slate-500">${f(displayPrevCls)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 bg-blue-50/30 dark:bg-blue-900/10 font-mono text-blue-600">${f(displayCap)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono font-bold bg-slate-50 dark:bg-slate-800/50">${f(displayOpn)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-emerald-600 dark:text-emerald-400">${f(cash)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-emerald-600 dark:text-emerald-400">${f(online)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-emerald-600 dark:text-emerald-400">${f(roinet)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-emerald-600 dark:text-emerald-400">${f(jio)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-emerald-600 dark:text-emerald-400">${f(go2sms)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-amber-600 dark:text-amber-400">${f(credit)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-orange-600 dark:text-orange-400">${f(pending)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-rose-500 dark:text-rose-400">${f(damages)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-rose-600 dark:text-rose-400 font-bold italic">${f(deposit)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono font-bold text-primary bg-primary/5">${f(displayTotal)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50/20 dark:bg-emerald-900/10">${f(displayIncome)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-rose-600 dark:text-rose-400">${f(expense)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50/20 dark:bg-indigo-900/10">${f(displayProfit)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono font-bold text-emerald-700 dark:text-emerald-500">${f(displayNet)}</td>
                <td class="px-2 py-1.5 border-r border-slate-200 dark:border-slate-700 font-mono text-purple-600 dark:text-purple-400">${f(withdrawal)}</td>
                <td class="px-2 py-1.5 font-mono font-bold bg-primary/10 text-primary border-l-2 border-primary/30">
                    <div>${f(displayCls)}</div>
                </td>
            </tr>
        `);
    });

    // Reverse the rows to show newest at top, and fix S.No (total_length - current_index)
    const finalHtml = rowList.reverse().map((row, i) => row.replace('#ID#', rowList.length - i)).join('');
    tableBody.innerHTML = finalHtml;

    // Attach CSV Download Logic
    const dlBtn = document.getElementById('download-csv-btn');
    if (dlBtn) {
        dlBtn.addEventListener('click', () => {
            const table = document.querySelector('table');
            if (!table) return;

            let csvContent = "";
            const rows = table.querySelectorAll('tr');

            rows.forEach((row) => {
                const rowData = [];
                // Get header cells or data cells
                const cols = row.querySelectorAll('th, td');
                cols.forEach((col) => {
                    // Extract text content and escape internal quotes
                    // Handle currency formats and clean up unnecessary line breaks/spaces
                    let text = col.innerText || col.textContent;
                    // Remove rupee symbol and commas for clean numeric export if applicable
                    text = text.replace(/₹/g, '').replace(/\n/g, ' ').trim();
                    // Wrap every cell in quotes to handle commas natively
                    text = text.replace(/"/g, '""');
                    rowData.push('"' + text + '"');
                });
                csvContent += rowData.join(",") + "\n";
            });

            // Trigger file download
            const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.setAttribute("download", "transactions_ledger.csv");
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        });
    }
}

// Logic for Credit Ledger Page
function safeEscape(str) {
    return (str || '').toString().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

async function initCreditLedger() {
    const tableBody = document.getElementById('credit-table-body');
    if (!tableBody) return; // Exit if not on credit ledger page
    const addCustomerForm = document.getElementById('add-customer-form');

    const addTransactionForm = document.getElementById('credit-transaction-form');
    const addTransactionSection = document.getElementById('add-transaction-section');
    const backBtn = document.getElementById('back-to-ledger');
    const ledgerHeader = document.getElementById('ledger-header');
    const historyHeader = document.getElementById('history-header');
    const ledgerTitle = document.getElementById('ledger-title');
    const addCustomerBtn = document.getElementById('add-customer-btn');
    const addCustomerModal = document.getElementById('add-customer-modal');

    const summaryTotal = document.getElementById('summary-total-credit');
    const summaryReceived = document.getElementById('summary-received');
    const summaryPending = document.getElementById('summary-pending');
    const searchInput = document.getElementById('customer-search');

    let currentView = 'ledger'; // 'ledger' or 'details'
    let activeCustomerId = null;

    async function renderView() {
        console.log("Rendering Credit Ledger View...");
        try {
            const customers = await loadCustomers();
            const credits = await loadCredits();

            let displayTotal = 0;
            let displayReceived = 0;
            let displayPending = 0;

            const nowMs = Date.now();
            const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
            const thirtyDaysAgoMs = nowMs - thirtyDaysMs;
            const sixtyDaysAgoMs = nowMs - (2 * thirtyDaysMs);

            let currPeriodCredit = 0;
            let prevPeriodCredit = 0;
            let currPeriodReceived = 0;
            let prevPeriodReceived = 0;
            let totalCreditUpToThirtyDaysAgo = 0;
            let totalPaidUpToThirtyDaysAgo = 0;

            credits.forEach(cr => {
                const crDateMs = new Date(cr.date).getTime();
                const amt = parseFloat(cr.amount || 0);
                const pd = parseFloat(cr.paid || 0);

                if (!isNaN(crDateMs)) {
                    if (crDateMs >= thirtyDaysAgoMs) {
                        currPeriodCredit += amt;
                        currPeriodReceived += pd;
                    } else if (crDateMs >= sixtyDaysAgoMs && crDateMs < thirtyDaysAgoMs) {
                        prevPeriodCredit += amt;
                        prevPeriodReceived += pd;
                    }

                    if (crDateMs < thirtyDaysAgoMs) {
                        totalCreditUpToThirtyDaysAgo += amt;
                        totalPaidUpToThirtyDaysAgo += pd;
                    }
                }
            });

            tableBody.innerHTML = '';

            if (currentView === 'ledger') {
                if (ledgerTitle) ledgerTitle.innerText = "Ledger Details";
                if (backBtn) backBtn.classList.add('hidden');
                if (addTransactionSection) addTransactionSection.classList.add('hidden');
                if (addCustomerBtn) addCustomerBtn.classList.remove('hidden');
                if (ledgerHeader) ledgerHeader.classList.remove('hidden');
                if (historyHeader) historyHeader.classList.add('hidden');

                const getSetting = window.getAppSetting || ((k, d) => localStorage.getItem(k) !== 'false');
                const showActions = getSetting('CREDIT_LEDGER_SHOW_ACTIONS', true);
                const actionTh = document.getElementById('ledger-action-th');
                if (actionTh) {
                    if (showActions) actionTh.classList.remove('hidden');
                    else actionTh.classList.add('hidden');
                }
                const actionColClass = showActions ? '' : 'hidden';

                const tableContainer = document.getElementById('table-card-container');
                if (tableContainer) tableContainer.className = "lg:col-span-3 bg-white dark:bg-slate-900 rounded-xl border border-primary/10 shadow-sm overflow-hidden flex flex-col";
                const summarySidebar = document.getElementById('customer-summary-sidebar');
                if (summarySidebar) summarySidebar.classList.add('hidden');

                const queryStr = searchInput ? searchInput.value.toLowerCase() : '';
                const filteredCustomers = customers.filter(c => (c.name || '').toLowerCase().includes(queryStr));

                if (filteredCustomers.length === 0) {
                    tableBody.innerHTML = `<tr><td colspan="8" class="px-6 py-8 text-center text-slate-500 font-medium">No customers found. Add one above!</td></tr>`;
                } else {
                    filteredCustomers.forEach((cust, index) => {
                        const custCredits = credits.filter(cr => String(cr.customerId) === String(cust.id));
                        let custTotal = 0;
                        let custPaid = 0;
                        custCredits.forEach(cr => {
                            custTotal += parseFloat(cr.amount || 0);
                            custPaid += parseFloat(cr.paid || 0);
                        });
                        const custBal = custTotal - custPaid;

                        displayTotal += custTotal;
                        displayReceived += custPaid;
                        displayPending += custBal;

                        const status = custBal <= 0 && custTotal > 0 ? 'PAID' : (custPaid > 0 ? 'PARTIAL' : 'PENDING');
                        const statusClass = status === 'PAID' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20' :
                            (status === 'PARTIAL' ? 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border border-orange-500/20' :
                                'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20');

                        const custNameStr = cust.name || 'Unknown';
                        const initial = custNameStr.split(' ').map(n => n[0] || '').join('').toUpperCase().substring(0, 2);
                        const phoneDisplay = cust.phone ? `<span class="font-mono text-xs font-bold text-slate-800 dark:text-slate-200">${safeEscape(cust.phone)}</span>` : `<span class="text-xs font-medium italic text-slate-400">Not Added</span>`;

                        const tr = document.createElement('tr');
                        tr.className = "hover:bg-primary/5 dark:hover:bg-primary/10 transition-colors cursor-pointer group border-b border-slate-100 dark:border-slate-800/50";
                        tr.onclick = (e) => {
                            if (e.target.closest('button')) return;
                            showCustomerDetails(cust.id);
                        };

                        tr.innerHTML = `
                            <td class="px-2.5 py-1.5 align-middle text-xs font-bold text-slate-500 w-10">${index + 1}</td>
                            <td class="px-2.5 py-1.5 align-middle whitespace-nowrap">
                                <div class="flex items-center gap-2">
                                    <div class="size-6 rounded-lg bg-primary/10 text-primary flex items-center justify-center font-black text-[10px] shadow-inner shrink-0">${initial}</div>
                                    <span class="text-xs font-bold text-slate-800 dark:text-white group-hover:text-primary transition-colors">${safeEscape(custNameStr)}</span>
                                </div>
                            </td>
                            <td class="px-2.5 py-1.5 align-middle whitespace-nowrap">${phoneDisplay}</td>
                            <td class="px-2.5 py-1.5 align-middle text-xs font-bold text-right whitespace-nowrap ${custBal > 0 ? 'text-orange-600 dark:text-orange-400 font-black' : 'text-emerald-600 dark:text-emerald-400'}">${formatCurrency(custBal)}</td>
                            <td class="px-2.5 py-1.5 align-middle text-xs font-semibold text-slate-700 dark:text-slate-300 text-right whitespace-nowrap">${formatCurrency(custPaid)}</td>
                            <td class="px-2.5 py-1.5 align-middle text-xs font-black text-slate-800 dark:text-white text-right whitespace-nowrap">${formatCurrency(custTotal)}</td>
                            <td class="px-2.5 py-1.5 align-middle text-center whitespace-nowrap">
                                <span class="px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider shadow-sm ${statusClass}">${status}</span>
                            </td>
                            <td class="px-2.5 py-1.5 align-middle text-right action-col ${actionColClass}">
                                <div class="flex gap-1 justify-end whitespace-nowrap items-center">
                                    <button onclick="event.stopPropagation(); showCustomerDetails('${cust.id || cust.firebaseId}')" class="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-primary bg-primary/10 hover:bg-primary hover:text-white border border-primary/20 rounded-md transition-all cursor-pointer" title="View Details">
                                        <span class="material-symbols-outlined text-[13px]">visibility</span>
                                        <span>View</span>
                                    </button>
                                    <button onclick="event.stopPropagation(); openEditCustomerModal('${cust.id || cust.firebaseId}', '${safeEscape(custNameStr)}', '${safeEscape(cust.phone || '')}')" class="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-blue-600 dark:text-blue-400 bg-blue-500/10 hover:bg-blue-500 hover:text-white border border-blue-500/20 rounded-md transition-all cursor-pointer" title="Edit Contact">
                                        <span class="material-symbols-outlined text-[13px]">edit</span>
                                        <span>Edit</span>
                                    </button>
                                    <button onclick="event.stopPropagation(); deleteLedgerCustomer('${cust.id || cust.firebaseId}', ${custBal})" class="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-rose-500 bg-rose-500/10 hover:bg-rose-500 hover:text-white border border-rose-500/20 rounded-md transition-all cursor-pointer" title="Delete Customer">
                                        <span class="material-symbols-outlined text-[13px]">delete</span>
                                        <span>Delete</span>
                                    </button>
                                </div>
                            </td>
                        `;
                        tableBody.appendChild(tr);
                    });
                }
            } else {
                const cust = customers.find(c => String(c.id) === String(activeCustomerId));
                if (!cust) {
                    showMainLedger();
                    return;
                }

                const custName = cust.name || 'Unknown';
                if (ledgerTitle) ledgerTitle.innerText = custName;
                if (backBtn) backBtn.classList.remove('hidden');
                if (addTransactionSection) addTransactionSection.classList.add('hidden');
                if (addCustomerBtn) addCustomerBtn.classList.add('hidden');
                if (ledgerHeader) ledgerHeader.classList.add('hidden');
                if (historyHeader) historyHeader.classList.remove('hidden');

                const tableContainer = document.getElementById('table-card-container');
                if (tableContainer) tableContainer.className = "lg:col-span-2 bg-white dark:bg-slate-900 rounded-xl border border-primary/10 shadow-sm overflow-hidden flex flex-col";
                const summarySidebar = document.getElementById('customer-summary-sidebar');
                if (summarySidebar) summarySidebar.classList.remove('hidden');

                const custCredits = credits.filter(cr => String(cr.customerId) === String(activeCustomerId));
                custCredits.sort((a, b) => {
                    const d1 = new Date(a.date);
                    const d2 = new Date(b.date);
                    if (d1.getTime() !== d2.getTime()) return d2 - d1;
                    return (b.id || 0) - (a.id || 0);
                });

                let custTotalCredit = 0;
                let custTotalPaid = 0;
                custCredits.forEach(cr => {
                    custTotalCredit += parseFloat(cr.amount || 0);
                    custTotalPaid += parseFloat(cr.paid || 0);
                });
                const custBalanceDue = custTotalCredit - custTotalPaid;
                const statusStr = custBalanceDue <= 0 && custTotalCredit > 0 ? 'PAID' : (custTotalPaid > 0 ? 'PARTIAL' : 'PENDING');
                const statusBadgeClass = statusStr === 'PAID' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20' : (statusStr === 'PARTIAL' ? 'bg-orange-500/10 text-orange-600 dark:text-orange-400 border border-orange-500/20' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20');

                const initialStr = custName.split(' ').map(n => n[0] || '').join('').toUpperCase().substring(0, 2);
                const summaryAvatar = document.getElementById('summary-avatar');
                const summaryName = document.getElementById('summary-name');
                const summaryPhone = document.getElementById('summary-phone');
                const summaryBalance = document.getElementById('summary-balance');
                const summaryStatusBadge = document.getElementById('summary-status-badge');
                const summaryProgressPct = document.getElementById('summary-progress-pct');
                const summaryProgressBar = document.getElementById('summary-progress-bar');
                const summaryStatTotal = document.getElementById('summary-stat-total');
                const summaryStatPaid = document.getElementById('summary-stat-paid');
                const summaryCount = document.getElementById('summary-count');
                const summaryLastDate = document.getElementById('summary-last-date');

                if (summaryAvatar) summaryAvatar.innerText = initialStr;
                if (summaryName) summaryName.innerText = custName;
                if (summaryPhone) summaryPhone.innerText = cust.phone ? "+91 " + cust.phone : "No Contact Added";
                if (summaryBalance) summaryBalance.innerText = formatCurrency(custBalanceDue);
                if (summaryStatusBadge) {
                    summaryStatusBadge.innerText = statusStr;
                    summaryStatusBadge.className = `mt-2 px-3 py-1 rounded-full text-xs font-black uppercase shadow-sm ${statusBadgeClass}`;
                }
                const progressPctVal = custTotalCredit > 0 ? Math.min(100, Math.round((custTotalPaid / custTotalCredit) * 100)) : 0;
                if (summaryProgressPct) summaryProgressPct.innerText = `${progressPctVal}%`;
                if (summaryProgressBar) summaryProgressBar.style.width = `${progressPctVal}%`;
                if (summaryStatTotal) summaryStatTotal.innerText = formatCurrency(custTotalCredit);
                if (summaryStatPaid) summaryStatPaid.innerText = formatCurrency(custTotalPaid);
                if (summaryCount) summaryCount.innerText = custCredits.length;
                if (summaryLastDate) {
                    summaryLastDate.innerText = custCredits.length > 0 ? formatStandardDate(custCredits[0].date) : '-';
                }

                if (custCredits.length === 0) {
                    tableBody.innerHTML = `<tr><td colspan="6" class="px-6 py-8 text-center text-slate-500 font-medium">No transactions yet for this customer.</td></tr>`;
                } else {
                    custCredits.forEach((cr, index) => {
                        const creditAmt = parseFloat(cr.amount || 0);
                        const paidAmt = parseFloat(cr.paid || 0);

                        displayTotal += creditAmt;
                        displayReceived += paidAmt;

                        const tr = document.createElement('tr');
                        tr.className = "hover:bg-primary/5 dark:hover:bg-primary/10 transition-colors py-1.5 border-b border-slate-100 dark:border-slate-800/50";
                        tr.innerHTML = `
                            <td class="px-2.5 py-1.5 align-middle text-xs font-bold text-slate-500 w-10">${index + 1}</td>
                            <td class="px-2.5 py-1.5 align-middle text-xs font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">${formatStandardDate(cr.date)}</td>
                            <td class="px-2.5 py-1.5 align-middle text-xs font-bold text-right text-orange-600 dark:text-orange-400 whitespace-nowrap">${creditAmt > 0 ? formatCurrency(creditAmt) : '-'}</td>
                            <td class="px-2.5 py-1.5 align-middle text-xs font-bold text-right text-emerald-600 dark:text-emerald-400 whitespace-nowrap">${paidAmt > 0 ? formatCurrency(paidAmt) : '-'}</td>
                            <td class="px-2.5 py-1.5 align-middle text-xs text-slate-600 dark:text-slate-300 font-medium italic whitespace-nowrap">${safeEscape(cr.note || '')}</td>
                        `;
                        tableBody.appendChild(tr);
                    });
                    displayPending = displayTotal - displayReceived;
                }
            }

            if (summaryTotal) summaryTotal.innerText = formatCurrency(displayTotal);
            if (summaryReceived) summaryReceived.innerText = formatCurrency(displayReceived);
            if (summaryPending) {
                summaryPending.innerText = formatCurrency(displayPending);
                localStorage.setItem('CREDIT_LEDGER_TOTAL_PENDING', displayPending);
            }

            const currPendingVal = displayTotal - displayReceived;
            const prevPendingVal = totalCreditUpToThirtyDaysAgo - totalPaidUpToThirtyDaysAgo;

            const updateTrendEl = (elId, currVal, prevVal) => {
                const el = document.getElementById(elId);
                if (!el) return;
                if (prevVal <= 0) {
                    el.style.display = 'none';
                    el.innerHTML = '';
                } else {
                    el.style.display = 'flex';
                    const pct = ((currVal - prevVal) / prevVal) * 100;
                    if (pct > 0) {
                        el.className = 'text-emerald-500 font-bold text-xs flex items-center bg-emerald-500/10 px-2.5 py-0.5 rounded-full shadow-sm tracking-wide';
                        el.innerHTML = '<span class="material-symbols-outlined text-xs mr-0.5 font-bold">arrow_upward</span>+' + pct.toFixed(1) + '%';
                    } else if (pct < 0) {
                        el.className = 'text-rose-500 font-bold text-xs flex items-center bg-rose-500/10 px-2.5 py-0.5 rounded-full shadow-sm tracking-wide';
                        el.innerHTML = '<span class="material-symbols-outlined text-xs mr-0.5 font-bold">arrow_downward</span>' + pct.toFixed(1) + '%';
                    } else {
                        el.className = 'text-slate-500 font-bold text-xs flex items-center bg-slate-500/10 px-2.5 py-0.5 rounded-full shadow-sm tracking-wide';
                        el.innerHTML = '0%';
                    }
                }
            };

            updateTrendEl('trend-total-credit', currPeriodCredit, prevPeriodCredit);
            updateTrendEl('trend-received', currPeriodReceived, prevPeriodReceived);
            updateTrendEl('trend-pending', currPendingVal, prevPendingVal);

            const pagInfo = document.getElementById('pagination-info');
            if (pagInfo) {
                pagInfo.innerText = currentView === 'ledger' ?
                    `Showing ${customers.length} customers` :
                    `Showing transactions for customer`;
            }
        } catch (err) {
            console.error("renderView error:", err);
        }
    }

    // Success Toast
    function showSuccessToast(message) {
        let toast = document.getElementById('cl-success-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'cl-success-toast';
            toast.style.cssText = `
                position: fixed; top: 24px; right: 24px; z-index: 9999;
                display: flex; align-items: center; gap: 12px;
                background: #fff; border: 1px solid #e2e8f0;
                border-left: 4px solid #22c55e;
                padding: 14px 20px; border-radius: 12px;
                box-shadow: 0 8px 30px rgba(0,0,0,0.12);
                font-family: Inter, sans-serif; font-size: 14px; font-weight: 600;
                color: #1e293b; min-width: 260px;
                transform: translateX(120%); transition: transform 0.35s cubic-bezier(0.34₹.56,0.64₹);
            `;
            document.body.appendChild(toast);
        }
        toast.innerHTML = `
            <span style="color:#22c55e;font-size:22px;line-height:1" class="material-symbols-outlined">check_circle</span>
            <span>${message}</span>
        `;
        requestAnimationFrame(() => {
            requestAnimationFrame(() => { toast.style.transform = 'translateX(0)'; });
        });
        clearTimeout(toast._hideTimer);
        toast._hideTimer = setTimeout(() => {
            toast.style.transform = 'translateX(120%)';
        }, 2500);
    }

    function showErrorToast(message) {
        let toast = document.getElementById('cl-error-toast');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'cl-error-toast';
            toast.style.cssText = `
                position: fixed; top: 24px; right: 24px; z-index: 9999;
                display: flex; align-items: center; gap: 12px;
                background: #fff; border: 1px solid #e2e8f0;
                border-left: 4px solid #ef4444;
                padding: 14px 20px; border-radius: 12px;
                box-shadow: 0 8px 30px rgba(0,0,0,0.12);
                font-family: Inter, sans-serif; font-size: 14px; font-weight: 600;
                color: #1e293b; min-width: 260px;
                transform: translateX(120%); transition: transform 0.35s cubic-bezier(0.34₹.56,0.64₹);
            `;
            document.body.appendChild(toast);
        }
        toast.innerHTML = `
            <span style="color:#ef4444;font-size:22px;line-height:1" class="material-symbols-outlined">error</span>
            <span>${message}</span>
        `;
        requestAnimationFrame(() => {
            requestAnimationFrame(() => { toast.style.transform = 'translateX(0)'; });
        });
        clearTimeout(toast._hideTimer);
        toast._hideTimer = setTimeout(() => {
            toast.style.transform = 'translateX(120%)';
        }, 2500);
    }

    // Modal Handlers
    window.openAddCustomerModal = () => {
        if (addCustomerModal) addCustomerModal.classList.remove('hidden');
        const input = document.getElementById('new-customer-name');
        if (input) input.focus();
    };

    window.closeAddCustomerModal = () => {
        if (addCustomerModal) addCustomerModal.classList.add('hidden');
        if (addCustomerForm) addCustomerForm.reset();
    };

    window.openEditCustomerModal = (id, name, phone) => {
        const modal = document.getElementById('edit-customer-modal');
        const idInput = document.getElementById('edit-customer-id');
        const nameInput = document.getElementById('edit-customer-name');
        const phoneInput = document.getElementById('edit-customer-phone');
        const errorEl = document.getElementById('edit-phone-error');

        if (modal) modal.classList.remove('hidden');
        if (idInput) idInput.value = id;
        if (nameInput) nameInput.value = name;
        if (phoneInput) phoneInput.value = phone || '';
        if (errorEl) errorEl.classList.add('hidden');
    };

    window.closeEditCustomerModal = () => {
        const modal = document.getElementById('edit-customer-modal');
        if (modal) modal.classList.add('hidden');
    };

    const editCustomerForm = document.getElementById('edit-customer-form');
    if (editCustomerForm) {
        const newForm = editCustomerForm.cloneNode(true);
        editCustomerForm.parentNode.replaceChild(newForm, editCustomerForm);
        newForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const id = document.getElementById('edit-customer-id')?.value;
            const name = document.getElementById('edit-customer-name')?.value?.trim();
            const phone = document.getElementById('edit-customer-phone')?.value?.trim() || '';
            const errorEl = document.getElementById('edit-phone-error');

            if (!name) return;

            if (phone && !/^\d{10}$/.test(phone)) {
                if (errorEl) errorEl.classList.remove('hidden');
                return;
            }
            if (errorEl) errorEl.classList.add('hidden');

            try {
                const customers = await loadCustomers();
                const existingCust = customers.find(c => String(c.id) === String(id) || String(c.firebaseId) === String(id));
                if (existingCust) {
                    existingCust.name = name;
                    existingCust.phone = phone;
                    const res = await saveCustomer(existingCust);
                    if (res) {
                        closeEditCustomerModal();
                        showSuccessToast('Contact number saved successfully! âœ…');
                        await renderView();
                    }
                } else {
                    showErrorToast('Customer record not found.');
                }
            } catch (err) {
                console.error("Save contact error:", err);
                showErrorToast('Failed to save contact number.');
            }
        });
    }

    // Handlers
    addCustomerForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = document.getElementById('new-customer-name');
        const phoneInput = document.getElementById('new-customer-phone');
        const rawName = input?.value || '';
        const rawPhone = phoneInput?.value?.trim() || '';
        const normalizedName = rawName.replace(/\s+/g, ' ').trim();

        if (rawPhone && !/^\d{10}$/.test(rawPhone)) {
            document.getElementById('add-phone-error')?.classList.remove('hidden');
            return;
        }
        document.getElementById('add-phone-error')?.classList.add('hidden');

        if (normalizedName) {
            try {
                const existingCustomers = await loadCustomers();
                const isDuplicate = existingCustomers.some(c => c.name && c.name.replace(/\s+/g, ' ').trim().toLowerCase() === normalizedName.toLowerCase() && String(c.id) !== String(activeCustomerId));
                if (isDuplicate) {
                    showErrorToast('Customer already exists in Credit Ledger.');
                    return;
                }
                const res = await saveCustomer({ id: Date.now(), name: normalizedName, phone: rawPhone });
                if (res) {
                    if (typeof closeAddCustomerModal === 'function') closeAddCustomerModal();
                    else addCustomerForm.reset();
                    showSuccessToast('Customer added successfully! ðŸŽ‰');
                    await renderView();
                }
            } catch (err) {
                console.error("Add customer error:", err);
                showErrorToast(err.message);
            }
        }
    });

    if (addTransactionForm) {
        addTransactionForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
                const amtVal = parseFloat(document.getElementById('trans-amount').value) || 0;
                const credit = {
                    id: Date.now(),
                    customerId: activeCustomerId,
                    amount: amtVal,
                    paid: 0,
                    type: document.getElementById('trans-type').value,
                    date: document.getElementById('trans-date').value,
                    note: document.getElementById('trans-note').value
                };

                if (credit.type === 'payment') {
                    credit.paid = credit.amount;
                    credit.amount = 0;
                }

                const rawDate = new Date(credit.date);
                credit.date = isNaN(rawDate) ? credit.date : rawDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

                if (credit.amount > 0 || credit.paid > 0) {
                    const res = await saveCredit(credit);
                    if (res) {
                        addTransactionForm.reset();
                        const dateInput = document.getElementById('trans-date');
                        if (dateInput) dateInput.valueAsDate = new Date();
                        showSuccessToast('Transaction saved successfully! âœ…');
                        await renderView();
                    }
                }
            } catch (err) {
                console.error("Credit save error:", err);
                alert("Error: " + err.message);
            }
        });
    }

    window.showCustomerDetails = async (id) => {
        currentView = 'details';
        activeCustomerId = id;
        const dateInput = document.getElementById('trans-date');
        if (dateInput) dateInput.valueAsDate = new Date();
        await renderView();
    };

    window.showMainLedger = async () => {
        currentView = 'ledger';
        activeCustomerId = null;
        await renderView();
    };

    // Delete Modal Elements
    const deleteModal = document.getElementById('delete-confirm-modal');
    const deleteModalTitle = document.getElementById('delete-modal-title');
    const deleteModalDesc = document.getElementById('delete-modal-description');
    const confirmDeleteBtn = document.getElementById('confirm-delete-btn');
    const cancelDeleteBtn = document.getElementById('cancel-delete-btn');
    let deleteId = null;
    let deleteType = null; // 'customer' or 'transaction'

    function showDeleteBlockedModal() {
        let modal = document.getElementById('delete-blocked-modal');
        if (!modal) {
            modal = document.createElement('div');
            modal.id = 'delete-blocked-modal';
            modal.className = 'fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fadeIn';
            modal.innerHTML = `
                <div class="bg-white dark:bg-slate-900 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden border border-slate-200 dark:border-slate-800 animate-scaleUp">
                    <div class="p-6 bg-rose-50 dark:bg-rose-950/40 border-l-4 border-rose-500 flex items-start gap-4">
                        <div class="size-10 rounded-full bg-rose-100 dark:bg-rose-900/50 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0 shadow-sm mt-0.5">
                            <span class="material-symbols-outlined text-2xl font-bold">warning</span>
                        </div>
                        <div class="space-y-1.5 flex-1">
                            <h3 class="text-base font-bold text-slate-900 dark:text-white leading-snug font-inter">Action Blocked</h3>
                            <p class="text-sm text-rose-700 dark:text-rose-300 font-medium leading-relaxed font-inter">
                                Customer cannot be deleted.<br>
                                Please clear the due balance by adding a credit received entry on the Daily TXN page first.
                            </p>
                        </div>
                    </div>
                    <div class="px-6 py-4 bg-slate-50 dark:bg-slate-800/50 flex justify-end border-t border-slate-100 dark:border-slate-800">
                        <button onclick="document.getElementById('delete-blocked-modal').classList.add('hidden')" class="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white dark:bg-white dark:text-slate-900 dark:hover:bg-slate-100 text-sm font-bold rounded-xl transition-all shadow-sm">
                            Understood
                        </button>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
        } else {
            modal.classList.remove('hidden');
        }
    }

    window.deleteLedgerCustomer = (id, balanceDue = 0) => {
        if (balanceDue > 0.01) {
            showDeleteBlockedModal();
            return;
        }
        deleteId = id;
        deleteType = 'customer';
        if (deleteModalTitle) deleteModalTitle.innerText = "Delete Customer?";
        if (deleteModalDesc) deleteModalDesc.innerText = "Are you sure you want to delete this customer? This will also remove all their credit and payment transactions. This action cannot be undone.";
        if (deleteModal) deleteModal.classList.remove('hidden');
    };

    window.deleteLedgerCredit = (id) => {
        deleteId = id;
        deleteType = 'transaction';
        if (deleteModalTitle) deleteModalTitle.innerText = "Delete Transaction?";
        if (deleteModalDesc) deleteModalDesc.innerText = "Are you sure you want to delete this transaction from the ledger? This action cannot be undone.";
        if (deleteModal) deleteModal.classList.remove('hidden');
    };

    if (confirmDeleteBtn) {
        confirmDeleteBtn.onclick = async () => {
            if (deleteId && deleteType) {
                const performDelete = async () => {
                    confirmDeleteBtn.disabled = true;
                    if (cancelDeleteBtn) cancelDeleteBtn.disabled = true;
                    const originalText = confirmDeleteBtn.innerHTML;
                    confirmDeleteBtn.innerHTML = '<div class="flex items-center justify-center gap-2"><span class="material-symbols-outlined animate-spin text-lg">sync</span><span>Deleting...</span></div>';
                    
                    try {
                        if (deleteType === 'customer') {
                            await deleteCustomer(deleteId);
                            showSuccessToast('Customer deleted successfully. ðŸ—‘ï¸');
                        } else {
                            await deleteCredit(deleteId);
                            showSuccessToast('Transaction deleted successfully. âœ…');
                        }
                        
                        if (deleteModal) deleteModal.classList.add('hidden');
                        await renderView();
                    } catch (err) {
                        console.error("Delete error:", err);
                        const errorModal = document.createElement('div');
                        errorModal.className = 'fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm animate-fadeIn';
                        errorModal.innerHTML = `
                            <div class="bg-white dark:bg-slate-900 w-full max-w-sm rounded-3xl shadow-2xl overflow-hidden border border-slate-200 dark:border-slate-800 animate-scaleUp p-8 text-center">
                                <div class="size-16 rounded-2xl bg-rose-50 dark:bg-rose-500/10 text-rose-500 flex items-center justify-center mx-auto mb-6">
                                    <span class="material-symbols-outlined text-4xl">error</span>
                                </div>
                                <h3 class="text-xl font-bold text-slate-900 dark:text-white mb-2">Deletion Failed</h3>
                                <p class="text-sm text-slate-500 font-medium mb-8">An error occurred while trying to delete.</p>
                                <div class="flex items-center gap-3">
                                    <button class="cancel-err-btn flex-1 px-6 py-3.5 rounded-xl text-sm font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors">Cancel</button>
                                    <button class="retry-err-btn flex-1 px-6 py-3.5 rounded-xl text-sm font-bold bg-rose-500 hover:bg-rose-600 text-white shadow-lg shadow-rose-500/20 transition-all">Retry</button>
                                </div>
                            </div>
                        `;
                        document.body.appendChild(errorModal);
                        errorModal.querySelector('.cancel-err-btn').onclick = () => {
                            errorModal.remove();
                            if (deleteModal) deleteModal.classList.add('hidden');
                            deleteId = null;
                            deleteType = null;
                        };
                        errorModal.querySelector('.retry-err-btn').onclick = () => {
                            errorModal.remove();
                            performDelete();
                        };
                    } finally {
                        confirmDeleteBtn.disabled = false;
                        if (cancelDeleteBtn) cancelDeleteBtn.disabled = false;
                        confirmDeleteBtn.innerHTML = originalText;
                        if (deleteModal && deleteModal.classList.contains('hidden')) {
                            deleteId = null;
                            deleteType = null;
                        }
                    }
                };
                performDelete();
            }
        };
    }

    if (cancelDeleteBtn) {
        cancelDeleteBtn.onclick = () => {
            if (deleteModal) deleteModal.classList.add('hidden');
            deleteId = null;
            deleteType = null;
        };
    }

    if (searchInput) {
        searchInput.addEventListener('input', renderView);
    }

    renderView();
}

window.goToCashCalculator = () => {
    // Open the cash calculator modal instead of navigating away
    if (window._openCashCalculatorModal) {
        window._openCashCalculatorModal();
    } else {
        const modal = document.getElementById('cash-calculator-modal');
        const panel = document.getElementById('cash-calculator-panel');
        if (modal && panel) {
            modal.classList.remove('hidden');
            modal.classList.add('flex');
            void modal.offsetWidth;
            panel.classList.remove('scale-95', 'opacity-0');
            panel.classList.add('scale-100', 'opacity-100');
        }
    }
};

window.goToDamagesToSelect = () => {
    const form = document.getElementById('add-entry-form');
    const datePicker = document.getElementById('entry-date-picker');
    if (form) {
        const formData = {};
        new FormData(form).forEach((value, key) => formData[key] = value);
        // Also save the date since date picker is outside the <form> tag
        if (datePicker) formData['__entry_date__'] = datePicker.value;
        sessionStorage.setItem('add_entry_form_data', JSON.stringify(formData));
    }
    window.location.href = 'damaged-currency-code.html';
};

window.useTotalDamages = (amount) => {
    localStorage.setItem('selected_damages_transfer', amount);
    window.location.href = 'add-entry-code.html';
};

// --- Customer Deposit Module ---
async function initCustomerDeposit() {
    const tableBody = document.getElementById('customer-deposit-table-body');
    if (!tableBody) return; // Exit if not on customer deposit page

    function safeSwal(titleOrOpts, text = '', icon = '') {
        if (typeof Swal !== 'undefined') {
            return Swal.fire(titleOrOpts, text, icon);
        } else {
            if (typeof titleOrOpts === 'object') {
                const options = titleOrOpts;
                if (options.icon === 'warning' || options.icon === 'error') {
                    alert(`âš ï¸ ${options.title || ''}\n\n${options.text || ''}`);
                    return Promise.resolve({ isConfirmed: true });
                } else if (options.showCancelButton) {
                    const confirmed = confirm(`${options.title || ''}\n\n${options.text || ''}`);
                    return Promise.resolve({ isConfirmed: confirmed });
                } else {
                    alert(`âœ… ${options.title || ''}\n\n${options.text || ''}`);
                    return Promise.resolve({ isConfirmed: true });
                }
            } else {
                if (icon === 'warning' || icon === 'error') {
                    alert(`âš ï¸ ${titleOrOpts || ''}\n\n${text || ''}`);
                } else {
                    alert(`âœ… ${titleOrOpts || ''}\n\n${text || ''}`);
                }
                return Promise.resolve({ isConfirmed: true });
            }
        }
    }

    const addCustomerForm = document.getElementById('add-customer-form');
    const addCustomerModal = document.getElementById('add-customer-modal');
    const searchInput = document.getElementById('customer-search');

    const summaryCustomers = document.getElementById('summary-total-customers');
    const summaryTotalIn = document.getElementById('summary-total-in');
    const summaryTotalOut = document.getElementById('summary-total-out');
    const summaryNetBalance = document.getElementById('summary-net-balance');

    const ledgerTitle = document.getElementById('ledger-title');
    const backBtn = document.getElementById('back-to-ledger');
    const ledgerHeader = document.getElementById('ledger-header');
    const historyHeader = document.getElementById('history-header');

    let currentView = 'ledger'; // 'ledger' or 'history'
    let activeCustomerName = '';

    async function renderView() {
        console.log("[CustDeposit] Rendering view... currentView:", currentView);
        try {
            const customers = await loadCustomers("deposit_customers");
            
            const txnRef = collection(db, "daily_transactions");
            const q = query(txnRef, where("type", "in", ["CUST_MONEY_IN", "CUST_MONEY_OUT"]));
            const querySnapshot = await getDocs(q);
            const txns = querySnapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

            txns.sort((a, b) => {
                const dateA = new Date(a.date).getTime();
                const dateB = new Date(b.date).getTime();
                if (dateA !== dateB) return dateB - dateA;
                return (b.timestamp?.seconds || 0) - (a.timestamp?.seconds || 0);
            });

            let totalInSum = 0;
            let totalOutSum = 0;

            const breakdown = {};
            txns.forEach(t => {
                const rawName = (t.note || 'Unknown').trim();
                const nameKey = rawName.toLowerCase();
                const amt = parseFloat(t.amount || 0);
                if (!breakdown[nameKey]) breakdown[nameKey] = { name: rawName, in: 0, out: 0, list: [] };
                
                if (t.type === 'CUST_MONEY_IN') {
                    breakdown[nameKey].in += amt;
                    totalInSum += amt;
                } else if (t.type === 'CUST_MONEY_OUT') {
                    breakdown[nameKey].out += amt;
                    totalOutSum += amt;
                }
                breakdown[nameKey].list.push(t);
            });

            const netBalanceSum = totalInSum - totalOutSum;

            if (summaryCustomers) summaryCustomers.innerText = customers.length;
            if (summaryTotalIn) summaryTotalIn.innerText = '₹' + totalInSum.toLocaleString('en-IN', { minimumFractionDigits: 2 });
            if (summaryTotalOut) summaryTotalOut.innerText = '₹' + totalOutSum.toLocaleString('en-IN', { minimumFractionDigits: 2 });
            if (summaryNetBalance) summaryNetBalance.innerText = '₹' + netBalanceSum.toLocaleString('en-IN', { minimumFractionDigits: 2 });

            tableBody.innerHTML = '';

            if (currentView === 'ledger') {
                if (ledgerTitle) ledgerTitle.innerText = "Deposit Ledger Details";
                if (backBtn) backBtn.classList.add('hidden');
                if (ledgerHeader) ledgerHeader.classList.remove('hidden');
                if (historyHeader) historyHeader.classList.add('hidden');

                const getSetting = window.getAppSetting || ((k, d) => localStorage.getItem(k) !== 'false');
                const showActions = getSetting('DEPOSIT_SHOW_ACTIONS', true);
                const actionTh = document.getElementById('deposit-action-th');
                if (actionTh) {
                    if (showActions) actionTh.classList.remove('hidden');
                    else actionTh.classList.add('hidden');
                }
                const actionColClass = showActions ? '' : 'hidden';

                const tableContainer = document.getElementById('table-card-container');
                if (tableContainer) tableContainer.className = "lg:col-span-3 bg-white dark:bg-slate-900 rounded-xl border border-primary/10 shadow-sm overflow-hidden flex flex-col";
                const summarySidebar = document.getElementById('customer-summary-sidebar');
                if (summarySidebar) summarySidebar.classList.add('hidden');

                const filterText = searchInput ? searchInput.value.trim().toLowerCase() : '';
                const filteredCustomers = customers.filter(c => {
                    const nameMatch = c.name && c.name.toLowerCase().includes(filterText);
                    const phoneMatch = c.phone && c.phone.includes(filterText);
                    return nameMatch || phoneMatch;
                });

                if (filteredCustomers.length === 0) {
                    tableBody.innerHTML = `<tr><td colspan="8" class="px-6 py-10 text-center text-slate-400 font-bold uppercase tracking-wider text-xs">No matching customers found</td></tr>`;
                    return;
                }

                filteredCustomers.forEach((cust, index) => {
                    const name = cust.name.trim();
                    const nameKey = name.toLowerCase();
                    const custData = breakdown[nameKey] || { in: 0, out: 0 };
                    const custIn = custData.in;
                    const custOut = custData.out;
                    const custNet = custIn - custOut;

                    const statusClass = custNet > 0 
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/20' 
                        : (custNet < 0 ? 'bg-rose-100 text-rose-800 dark:bg-rose-500/10 dark:text-rose-400 border border-rose-200 dark:border-rose-500/20' : 'bg-slate-100 text-slate-800 dark:bg-slate-500/10 dark:text-slate-400 border border-slate-200 dark:border-slate-500/20');
                    const statusText = custNet > 0 ? 'Active' : (custNet < 0 ? 'Overdrawn' : 'Settled');

                    const tr = document.createElement('tr');
                    tr.className = "hover:bg-primary/5 dark:hover:bg-primary/10 transition-colors cursor-pointer group border-b border-primary/5";
                    tr.onclick = (e) => {
                        if (e.target.closest('button')) return;
                        showCustomerDepositHistory(name);
                    };

                    const initial = name.split(' ').map(n => n[0] || '').join('').toUpperCase().substring(0, 2);
                    const phoneHtml = cust.phone ? `<span class="font-mono text-xs font-bold text-slate-800 dark:text-slate-200">${safeEscape(cust.phone)}</span>` : `<span class="text-xs font-medium italic text-slate-400">Not Added</span>`;

                    tr.innerHTML = `
                        <td class="px-2.5 py-1.5 align-middle text-xs font-bold text-slate-500 w-10">${index + 1}</td>
                        <td class="px-2.5 py-1.5 align-middle whitespace-nowrap">
                            <div class="flex items-center gap-2">
                                <div class="size-6 rounded-lg bg-primary/10 text-primary flex items-center justify-center font-black text-[10px] shadow-inner shrink-0">${initial}</div>
                                <span class="text-xs font-bold text-slate-800 dark:text-white group-hover:text-primary transition-colors">${safeEscape(name)}</span>
                            </div>
                        </td>
                        <td class="px-2.5 py-1.5 align-middle whitespace-nowrap">${phoneHtml}</td>
                        <td class="px-2.5 py-1.5 align-middle text-xs font-bold text-right whitespace-nowrap text-emerald-600 dark:text-emerald-400">₹${custIn.toLocaleString('en-IN')}</td>
                        <td class="px-2.5 py-1.5 align-middle text-xs font-bold text-right whitespace-nowrap text-rose-500 dark:text-rose-400">₹${custOut.toLocaleString('en-IN')}</td>
                        <td class="px-2.5 py-1.5 align-middle text-xs font-black text-right whitespace-nowrap ${custNet >= 0 ? 'text-teal-600 dark:text-teal-400' : 'text-rose-600 dark:text-rose-400'}">₹${custNet.toLocaleString('en-IN')}</td>
                        <td class="px-2.5 py-1.5 align-middle text-center whitespace-nowrap">
                            <span class="px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider shadow-sm ${statusClass}">${statusText}</span>
                        </td>
                        <td class="px-2.5 py-1.5 align-middle text-right whitespace-nowrap deposit-action-col ${actionColClass}">
                            <div class="flex gap-1 justify-end items-center whitespace-nowrap">
                                <button onclick="event.stopPropagation(); showCustomerDepositHistory('${safeEscape(name)}')" class="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-primary bg-primary/10 hover:bg-primary hover:text-white border border-primary/20 rounded-md transition-all cursor-pointer" title="View History">
                                    <span class="material-symbols-outlined text-[13px]">visibility</span>
                                    <span>View</span>
                                </button>
                                <button onclick="event.stopPropagation(); openEditDepositCustomerModal('${cust.id || cust.firebaseId}', '${safeEscape(name)}', '${safeEscape(cust.phone || '')}')" class="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-blue-600 dark:text-blue-400 bg-blue-500/10 hover:bg-blue-500 hover:text-white border border-blue-500/20 rounded-md transition-all cursor-pointer" title="Edit Contact">
                                    <span class="material-symbols-outlined text-[13px]">edit</span>
                                    <span>Edit</span>
                                </button>
                                <button onclick="event.stopPropagation(); deleteDepositCustomer('${cust.id || cust.firebaseId}', ${custNet})" class="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold text-rose-500 bg-rose-500/10 hover:bg-rose-500 hover:text-white border border-rose-500/20 rounded-md transition-all cursor-pointer" title="Delete Customer">
                                    <span class="material-symbols-outlined text-[13px]">delete</span>
                                    <span>Delete</span>
                                </button>
                            </div>
                        </td>
                    `;
                    tableBody.appendChild(tr);
                });
            } else {
                if (ledgerTitle) ledgerTitle.innerText = `Deposit History - ${activeCustomerName}`;
                if (backBtn) backBtn.classList.remove('hidden');
                if (ledgerHeader) ledgerHeader.classList.add('hidden');
                if (historyHeader) historyHeader.classList.remove('hidden');

                const cust = customers.find(c => c.name.trim() === activeCustomerName);
                const nameKey = activeCustomerName.trim().toLowerCase();
                const custData = breakdown[nameKey] || { in: 0, out: 0, list: [] };
                const historyList = custData.list;

                const tableContainer = document.getElementById('table-card-container');
                if (tableContainer) tableContainer.className = "lg:col-span-2 bg-white dark:bg-slate-900 rounded-xl border border-primary/10 shadow-sm overflow-hidden flex flex-col";
                const summarySidebar = document.getElementById('customer-summary-sidebar');
                if (summarySidebar) summarySidebar.classList.remove('hidden');

                const custIn = custData.in;
                const custOut = custData.out;
                const custNet = custIn - custOut;

                const statusStr = custNet > 0 ? 'Active' : (custNet < 0 ? 'Overdrawn' : 'Settled');
                const statusBadgeClass = custNet > 0 ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20' : (custNet < 0 ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20' : 'bg-slate-500/10 text-slate-600 dark:text-slate-400 border border-slate-500/20');

                const initialStr = activeCustomerName.split(' ').map(n => n[0] || '').join('').toUpperCase().substring(0, 2);
                const summaryAvatar = document.getElementById('summary-avatar');
                const summaryName = document.getElementById('summary-name');
                const summaryPhone = document.getElementById('summary-phone');
                const summaryBalance = document.getElementById('summary-balance');
                const summaryStatusBadge = document.getElementById('summary-status-badge');
                const summaryProgressPct = document.getElementById('summary-progress-pct');
                const summaryProgressBar = document.getElementById('summary-progress-bar');
                const summaryStatTotal = document.getElementById('summary-stat-total');
                const summaryStatPaid = document.getElementById('summary-stat-paid');
                const summaryCount = document.getElementById('summary-count');
                const summaryLastDate = document.getElementById('summary-last-date');

                if (summaryAvatar) summaryAvatar.innerText = initialStr;
                if (summaryName) summaryName.innerText = activeCustomerName;
                if (summaryPhone) summaryPhone.innerText = (cust && cust.phone) ? "+91 " + cust.phone : "No Contact Added";
                if (summaryBalance) summaryBalance.innerText = '₹' + custNet.toLocaleString('en-IN', { minimumFractionDigits: 2 });
                if (summaryStatusBadge) {
                    summaryStatusBadge.innerText = statusStr;
                    summaryStatusBadge.className = `mt-2 px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider shadow-sm ${statusBadgeClass}`;
                }
                const progressPctVal = custIn > 0 ? Math.min(100, Math.round((custOut / custIn) * 100)) : 0;
                if (summaryProgressPct) summaryProgressPct.innerText = `${progressPctVal}%`;
                if (summaryProgressBar) summaryProgressBar.style.width = `${progressPctVal}%`;
                if (summaryStatTotal) summaryStatTotal.innerText = '₹' + custIn.toLocaleString('en-IN');
                if (summaryStatPaid) summaryStatPaid.innerText = '₹' + custOut.toLocaleString('en-IN');
                if (summaryCount) summaryCount.innerText = historyList.length;
                if (summaryLastDate) summaryLastDate.innerText = historyList.length > 0 ? historyList[0].date : '-';

                if (historyList.length === 0) {
                    tableBody.innerHTML = `<tr><td colspan="5" class="px-6 py-10 text-center text-slate-400 font-bold uppercase tracking-wider text-xs">No transactions recorded for this customer</td></tr>`;
                    return;
                }

                historyList.forEach((txn, index) => {
                    const amount = parseFloat(txn.amount || 0);
                    const typeLabel = txn.type === 'CUST_MONEY_IN' 
                        ? `<span class="text-sm font-bold text-emerald-600 dark:text-emerald-400">+ ₹${amount.toLocaleString('en-IN')}</span>` 
                        : `-`;
                    const outLabel = txn.type === 'CUST_MONEY_OUT' 
                        ? `<span class="text-sm font-bold text-rose-500 dark:text-rose-400">- ₹${amount.toLocaleString('en-IN')}</span>` 
                        : `-`;

                    const modeDetails = txn.provider === 'Online' 
                        ? `<span class="px-2 py-0.5 rounded-lg border border-indigo-200 text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/20 text-[10px] font-black uppercase tracking-wider">${txn.provider} (${txn.depositBy || 'N/A'})</span>`
                        : `<span class="px-2 py-0.5 rounded-lg border border-slate-200 text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800 text-[10px] font-black uppercase tracking-wider">${txn.provider || 'Cash'}</span>`;

                    const tr = document.createElement('tr');
                    tr.className = "hover:bg-slate-50 dark:hover:bg-slate-800/30 transition-colors border-b border-primary/5";
                    tr.innerHTML = `
                        <td class="px-2.5 py-1.5 align-middle text-xs font-bold font-mono text-slate-400 w-10">${index + 1}</td>
                        <td class="px-2.5 py-1.5 align-middle text-xs font-semibold">${txn.date}</td>
                        <td class="px-2.5 py-1.5 align-middle text-xs text-right">${typeLabel}</td>
                        <td class="px-2.5 py-1.5 align-middle text-xs text-right">${outLabel}</td>
                        <td class="px-2.5 py-1.5 align-middle text-xs font-semibold whitespace-nowrap">${modeDetails}</td>
                    `;
                    tableBody.appendChild(tr);
                });
            }
        } catch (e) {
            console.error("[CustDeposit] Error rendering view:", e);
            tableBody.innerHTML = `<tr><td colspan="8" class="px-6 py-10 text-center text-rose-500 font-bold">Error loading deposit accounts: ${e.message}</td></tr>`;
        }
    }

    window.openAddCustomerModal = () => {
        if (addCustomerModal) addCustomerModal.classList.remove('hidden');
        const input = document.getElementById('new-customer-name');
        if (input) input.focus();
    };

    window.closeAddCustomerModal = () => {
        if (addCustomerModal) addCustomerModal.classList.add('hidden');
        if (addCustomerForm) addCustomerForm.reset();
        const errorEl = document.getElementById('add-phone-error');
        if (errorEl) errorEl.classList.add('hidden');
    };

    window.showCustomerDepositHistory = (name) => {
        currentView = 'history';
        activeCustomerName = name;
        renderView();
    };

    window.showMainLedger = () => {
        currentView = 'ledger';
        activeCustomerName = '';
        renderView();
    };

    if (addCustomerForm) {
        addCustomerForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const name = document.getElementById('new-customer-name')?.value?.trim();
            const phone = document.getElementById('new-customer-phone')?.value?.trim() || '';
            const errorEl = document.getElementById('add-phone-error');

            if (phone && !/^\d{10}$/.test(phone)) {
                if (errorEl) errorEl.classList.remove('hidden');
                return;
            }
            if (errorEl) errorEl.classList.add('hidden');

            try {
                const newCust = {
                    id: Date.now().toString(),
                    name: name,
                    phone: phone,
                    address: '',
                    date: new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0') + '-' + String(new Date().getDate()).padStart(2, '0')
                };
                await saveCustomer(newCust, "deposit_customers");
                closeAddCustomerModal();
                safeSwal({
                    icon: 'success',
                    title: 'Customer Added',
                    text: `Customer "${name}" saved successfully!`,
                    timer: 1500,
                    showConfirmButton: false
                });
                renderView();
            } catch (err) {
                console.error("Save customer error:", err);
                safeSwal('Error', 'Failed to save customer: ' + err.message, 'error');
            }
        });
    }

    if (searchInput) {
        searchInput.addEventListener('input', () => {
            if (currentView === 'ledger') {
                renderView();
            }
        });
    }

    window.openEditDepositCustomerModal = (id, name, phone) => {
        const modal = document.getElementById('edit-customer-modal');
        if (modal) {
            const idInput = document.getElementById('edit-customer-id');
            const nameInput = document.getElementById('edit-customer-name');
            const phoneInput = document.getElementById('edit-customer-phone');
            const errorEl = document.getElementById('edit-phone-error');
            
            if (idInput) idInput.value = id;
            if (nameInput) nameInput.value = name;
            if (phoneInput) phoneInput.value = phone;
            if (errorEl) errorEl.classList.add('hidden');
            
            modal.classList.remove('hidden');
        }
    };

    window.closeEditCustomerModal = () => {
        const modal = document.getElementById('edit-customer-modal');
        if (modal) modal.classList.add('hidden');
    };

    const editCustomerForm = document.getElementById('edit-customer-form');
    if (editCustomerForm) {
        // Remove potential existing submit listener to prevent conflict (since shared HTML element)
        const newForm = editCustomerForm.cloneNode(true);
        editCustomerForm.parentNode.replaceChild(newForm, editCustomerForm);
        newForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const id = document.getElementById('edit-customer-id')?.value;
            const name = document.getElementById('edit-customer-name')?.value?.trim();
            const phone = document.getElementById('edit-customer-phone')?.value?.trim() || '';
            const errorEl = document.getElementById('edit-phone-error');

            if (!name) return;

            if (phone && !/^\d{10}$/.test(phone)) {
                if (errorEl) errorEl.classList.remove('hidden');
                return;
            }
            if (errorEl) errorEl.classList.add('hidden');

            try {
                const customers = await loadCustomers("deposit_customers");
                const existingCust = customers.find(c => String(c.id) === String(id) || String(c.firebaseId) === String(id));
                if (existingCust) {
                    existingCust.name = name;
                    existingCust.phone = phone;
                    const res = await saveCustomer(existingCust, "deposit_customers");
                    if (res) {
                        closeEditCustomerModal();
                        safeSwal({
                            icon: 'success',
                            title: 'Contact Updated',
                            text: 'Contact number saved successfully! âœ…',
                            timer: 1500,
                            showConfirmButton: false
                        });
                        await renderView();
                    }
                }
            } catch (err) {
                console.error("Save contact error:", err);
                safeSwal('Error', 'Failed to save contact number: ' + err.message, 'error');
            }
        });
    }

    window.closeDeleteModal = () => {
        const modal = document.getElementById('delete-confirm-modal');
        if (modal) modal.classList.add('hidden');
    };

    window.deleteDepositCustomer = (id, netBalance) => {
        if (Math.abs(netBalance) > 0.01) {
            safeSwal({
                icon: 'warning',
                title: 'Action Blocked',
                text: 'Customer deposit account cannot be deleted while they have a non-zero balance. Please settle the balance first by recording a money out/in entry.',
                confirmButtonColor: '#7f13ec'
            });
            return;
        }

        const modal = document.getElementById('delete-confirm-modal');
        if (modal) {
            modal.classList.remove('hidden');
            const confirmBtn = document.getElementById('confirm-delete-btn');
            if (confirmBtn) {
                confirmBtn.onclick = async () => {
                    confirmBtn.disabled = true;
                    confirmBtn.innerText = 'Deleting...';
                    try {
                        await deleteCustomer(id, "deposit_customers");
                        modal.classList.add('hidden');
                        safeSwal({
                            icon: 'success',
                            title: 'Deleted!',
                            text: 'Customer deleted successfully. ðŸ—‘ï¸',
                            timer: 1500,
                            showConfirmButton: false
                        });
                        await renderView();
                    } catch (err) {
                        console.error("Delete customer error:", err);
                        safeSwal('Error', 'Failed to delete customer: ' + err.message, 'error');
                    } finally {
                        confirmBtn.disabled = false;
                        confirmBtn.innerText = 'Delete';
                    }
                };
            }
        }
    };

    renderView();
}

async function initDamagedCurrency() {
    const tableBody = document.getElementById('damaged-denomination-rows');
    if (!tableBody) return;

    // Clear any existing rows to prevent duplication if called twice
    tableBody.innerHTML = '';

    const denominations = [500, 200, 100, 50, 20, 10];
    const totalDisplay = document.getElementById('damaged-total-val-display');

    const updateTotals = () => {
        let grandTotal = 0;
        const counts = {};
        denominations.forEach(d => {
            const countInput = document.getElementById(`count-${d}`);
            const count = parseInt(countInput.value) || 0;
            const value = count * d;
            document.getElementById(`val-${d}`).innerText = formatCurrency(value);
            grandTotal += value;
            counts[d] = countInput.value;
        });
        totalDisplay.innerText = formatCurrency(grandTotal);

        // Save state to Firebase
        saveDamagedCurrency(counts);
        // Also keep local storage as backup/fallback
        localStorage.setItem('damaged_currency_counts', JSON.stringify(counts));
    };

    // Restore previous state from Firebase (with localStorage fallback)
    let savedCounts = await loadDamagedCurrency();
    if (Object.keys(savedCounts).length === 0) {
        savedCounts = JSON.parse(localStorage.getItem('damaged_currency_counts') || '{}');
    }

    denominations.forEach(d => {
        const tr = document.createElement('tr');
        tr.className = "hover:bg-slate-50/50 dark:hover:bg-slate-800/20 transition-colors";
        tr.innerHTML = `
            <td class="px-6 py-4">
                <div class="flex items-center gap-3">
                    <div class="size-8 rounded bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-xs font-bold text-slate-500">₹</div>
                    <span class="text-sm font-semibold">${d}</span>
                </div>
            </td>
            <td class="px-6 py-4 text-center">
                <input type="number" id="count-${d}" value="${savedCounts[d] || ''}" class="w-24 px-3 py-2 text-center rounded-lg border border-primary/10 bg-slate-50 dark:bg-slate-800/50 focus:ring-2 focus:ring-primary/20 outline-none transition-all font-bold" placeholder="0">
            </td>
            <td id="val-${d}" class="px-6 py-4 text-sm font-bold text-right text-slate-700 dark:text-slate-300">₹0</td>
        `;
        tableBody.appendChild(tr);

        const input = tr.querySelector('input');
        input.addEventListener('input', updateTotals);
    });

    window.transferTotal = () => {
        const totalText = totalDisplay.innerText;
        const total = parseFloat(totalText.replace(/[^0-9.-]/g, '')) || 0;
        if (total > 0) {
            window.useTotalDamages(total);
        } else {
                        window.Swal.fire({
                title: 'Transfer 0?',
                text: 'The total is ₹0. Transfer this as clear?',
                icon: 'question',
                showCancelButton: true,
                confirmButtonColor: '#3b82f6',
                cancelButtonColor: '#64748b',
                confirmButtonText: 'Yes, transfer'
            }).then((result) => {
                if (result.isConfirmed) {
                    window.useTotalDamages(0);
                }
            });
        }
    };

    // Initial calculation
    updateTotals();
}

// Sidebar Toggle Logic removed in favor of CSS Hover Implementation

// Logic for Reports Page
const _REPORTS_IDB_NAME = 'BizPerformReportsCacheDB';
const _REPORTS_IDB_STORE = 'cache_store';
function _openReportsCacheDB() {
    return new Promise((resolve, reject) => {
        if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
        const req = window.indexedDB.open(_REPORTS_IDB_NAME, 1);
        req.onupgradeneeded = () => {
            const idb = req.result;
            if (!idb.objectStoreNames.contains(_REPORTS_IDB_STORE)) {
                idb.createObjectStore(_REPORTS_IDB_STORE);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
async function _reportsIdbGet(key) {
    try {
        const idb = await _openReportsCacheDB();
        return await new Promise((resolve) => {
            const tx = idb.transaction(_REPORTS_IDB_STORE, 'readonly');
            const req = tx.objectStore(_REPORTS_IDB_STORE).get(key);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
        });
    } catch (_) { return null; }
}
async function _reportsIdbSet(key, value) {
    try {
        const idb = await _openReportsCacheDB();
        return await new Promise((resolve) => {
            const tx = idb.transaction(_REPORTS_IDB_STORE, 'readwrite');
            tx.objectStore(_REPORTS_IDB_STORE).put(value, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
        });
    } catch (_) { return false; }
}

async function initReports() {
    const reportContainer = document.getElementById('tab-overall');
    if (!reportContainer) return;
    const tableBody = document.getElementById('reports-table-body'); // Still kept as null if missing

    const setReportsCenterLoading = (show, title = 'Loading Analytics', subtitle = 'Calculating report metrics & insights...') => {
        const overlay = document.getElementById('reports-center-loading-overlay');
        const titleEl = document.getElementById('reports-loading-title');
        const subEl = document.getElementById('reports-loading-subtitle');
        if (!overlay) return;
        if (titleEl && title) titleEl.textContent = title;
        if (subEl && subtitle) subEl.textContent = subtitle;
        if (show) {
            overlay.classList.remove('hidden');
            overlay.classList.add('flex');
        } else {
            overlay.classList.add('hidden');
            overlay.classList.remove('flex');
        }
    };
    setReportsCenterLoading(true);

    let cachedEntries = null;
    let cachedWithdrawals = null;
    let cachedAccounts = null;
    let cachedDailyTxns = null;

    let _entriesPromise = null;
    let _withdrawalsPromise = null;
    let _accountsPromise = null;
    let _dailyTxnsPromise = null;

    function getEntries(forceRefresh = false) {
        if (!forceRefresh && cachedEntries) return Promise.resolve(cachedEntries);
        if (!forceRefresh && window._entriesCache && window._entriesCache.length > 0) {
            cachedEntries = [...window._entriesCache];
            return Promise.resolve(cachedEntries);
        }
        if (!_entriesPromise || forceRefresh) {
            _entriesPromise = loadEntries().then(res => { cachedEntries = res; return res; });
        }
        return _entriesPromise;
    }

    function getWithdrawals(forceRefresh = false) {
        if (!forceRefresh && cachedWithdrawals) return Promise.resolve(cachedWithdrawals);
        if (!_withdrawalsPromise || forceRefresh) {
            _withdrawalsPromise = loadBankWithdrawals().then(res => { cachedWithdrawals = res; return res; });
        }
        return _withdrawalsPromise;
    }

    function getAccounts(forceRefresh = false) {
        if (!forceRefresh && cachedAccounts) return Promise.resolve(cachedAccounts);
        if (!_accountsPromise || forceRefresh) {
            _accountsPromise = loadBankAccounts().then(res => { cachedAccounts = res; return res; });
        }
        return _accountsPromise;
    }

    const _scopedDailyTxnsCache = new Map();
    const _scopedDailyTxnsPromises = new Map();

    function getDateBoundsForScope(mode) {
        if (mode === 'date' && dateInput && dateInput.value) {
            const d = dateInput.value.trim();
            return { key: `date:${d}`, start: d, end: d, exact: d };
        }
        if (mode === 'month' && monthSelect && monthSelect.value) {
            const parts = monthSelect.value.trim().split(' ');
            const mName = parts[0];
            const yStr = parts[1];
            const monthNames = ['January','February','March','April','May','June','July','August','September','October','November','December'];
            const mIdx = monthNames.findIndex(n => n.toLowerCase() === String(mName || '').toLowerCase());
            if (mIdx >= 0 && /^\d{4}$/.test(String(yStr || ''))) {
                const mm = String(mIdx + 1).padStart(2, '0');
                return { key: `month:${yStr}-${mm}`, start: `${yStr}-${mm}-01`, end: `${yStr}-${mm}-31` };
            }
        }
        if (mode === 'year' && yearSelect && yearSelect.value) {
            const m = String(yearSelect.value).match(/FY\s+(\d{4})-/i);
            if (m) {
                const startYear = parseInt(m[1], 10);
                return { key: `year:${yearSelect.value}`, start: `${startYear}-04-01`, end: `${startYear + 1}-03-31` };
            }
        }
        return { key: 'overall', start: null, end: null };
    }

    async function getDailyTxnsForScope(mode, forceRefresh = false) {
        const bounds = getDateBoundsForScope(mode);
        if (!forceRefresh && cachedDailyTxns && cachedDailyTxns.length > 0) {
            if (!bounds.start) return cachedDailyTxns;
            return cachedDailyTxns.filter(t => t.date && t.date >= bounds.start && t.date <= bounds.end);
        }
        if (!forceRefresh && _scopedDailyTxnsCache.has(bounds.key)) {
            return _scopedDailyTxnsCache.get(bounds.key);
        }
        if (!forceRefresh && _scopedDailyTxnsPromises.has(bounds.key)) {
            return _scopedDailyTxnsPromises.get(bounds.key);
        }

        const dailyTxnCollection = collection(db, 'daily_transactions');
        let qRef = dailyTxnCollection;
        if (bounds.exact) {
            qRef = query(dailyTxnCollection, where('date', '==', bounds.exact));
        } else if (bounds.start && bounds.end) {
            qRef = query(dailyTxnCollection, where('date', '>=', bounds.start), where('date', '<=', bounds.end));
        }

        const p = getDocs(qRef).then(snap => {
            const docs = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            _scopedDailyTxnsCache.set(bounds.key, docs);
            if (bounds.key === 'overall') cachedDailyTxns = docs;
            _scopedDailyTxnsPromises.delete(bounds.key);
            return docs;
        }).catch(err => {
            _scopedDailyTxnsPromises.delete(bounds.key);
            throw err;
        });

        _scopedDailyTxnsPromises.set(bounds.key, p);
        return p;
    }

    function getDailyTxns(forceRefresh = false) {
        return getDailyTxnsForScope('overall', forceRefresh);
    }

    const tabs = document.querySelectorAll('.filter-tab');
    const searchInput = document.getElementById('report-search');
    const dateInput = document.getElementById('report-date');
    const monthSelect = document.getElementById('report-month');
    const yearSelect = document.getElementById('report-year');
    const btnApply = document.getElementById('btn-apply-filters');
    const countBadge = document.getElementById('entries-count-badge');

    const btnPrev = document.getElementById('btn-prev');
    const btnNext = document.getElementById('btn-next');
    const navDisplay = document.getElementById('nav-display-label');
    const navLabelTop = document.getElementById('nav-label-top');

    const containers = {
        date: document.getElementById('filter-date-container'),
        month: document.getElementById('filter-month-container'),
        year: document.getElementById('filter-year-container')
    };

    let currentMode = 'date';
    if (dateInput && !dateInput.value) {
        const _now = new Date();
        dateInput.value = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
    }

    const getFinancialYear = (d) => {
        if (isNaN(d)) return null;
        const year = d.getFullYear();
        const month = d.getMonth() + 1;
        if (month >= 4) {
            return `FY ${year}-${(year + 1).toString().slice(-2)}`;
        } else {
            return `FY ${year - 1}-${year.toString().slice(-2)}`;
        }
    };

    // Populate Filters
    async function populateFilters() {
        const entries = await getEntries();
        if (entries.length === 0) return;

        // Default date to today
        if (dateInput && !dateInput.value) {
            dateInput.value = new Date().toISOString().split('T')[0];
        }

        // Month options
        const months = [...new Set(entries.map(e => {
            const d = new Date(e.date);
            if (isNaN(d)) return null;
            return d.toLocaleString('default', { month: 'long', year: 'numeric' });
        }))].filter(Boolean).sort((a, b) => new Date(b) - new Date(a));

        if (monthSelect && months.length > 0) {
            monthSelect.innerHTML = months.map(m => `<option value="${m}">${m}</option>`).join('');
        }

        // Financial Year options
        const fySet = new Set();
        entries.forEach(e => {
            const d = new Date(e.date);
            const fy = getFinancialYear(d);
            if (fy) fySet.add(fy);
        });
        const years = [...fySet].sort((a, b) => b.localeCompare(a));

        if (yearSelect && years.length > 0) {
            yearSelect.innerHTML = years.map(y => `<option value="${y}">${y}</option>`).join('');
        }
    }

    function updateUI() {
        tabs.forEach(tab => {
            const isActive = tab.dataset.mode === currentMode;
            tab.classList.toggle('bg-primary', isActive);
            tab.classList.toggle('text-white', isActive);
            tab.classList.remove('text-slate-500');
            tab.classList.remove('hover:text-primary');

            if (!isActive) {
                tab.classList.add('text-slate-500');
                tab.classList.add('hover:text-primary');
            }
        });

        // Show/hide containers
        Object.keys(containers).forEach(mode => {
            if (containers[mode]) {
                containers[mode].classList.toggle('hidden', mode !== currentMode);
            }
        });

        // Toggle Nav Bar State
        if (currentMode === 'overall') {
            btnPrev?.classList.add('opacity-30', 'pointer-events-none');
            btnNext?.classList.add('opacity-30', 'pointer-events-none');
            if (navLabelTop) navLabelTop.innerText = 'Analysis Scope';
            if (navDisplay) navDisplay.innerText = 'All Time Records';
        } else {
            btnPrev?.classList.remove('opacity-30', 'pointer-events-none');
            btnNext?.classList.remove('opacity-30', 'pointer-events-none');
            if (navLabelTop) navLabelTop.innerText = `Viewing ${currentMode.charAt(0).toUpperCase() + currentMode.slice(1)}`;
            updateNavLabel();
        }
    }

    function updateNavLabel() {
        if (navDisplay) {
            if (currentMode === 'date') {
                const d = new Date(dateInput?.value);
                navDisplay.innerText = isNaN(d) ? 'Select Date' : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' });
            } else if (currentMode === 'month') {
                navDisplay.innerText = monthSelect?.value || 'Select Month';
            } else if (currentMode === 'year') {
                navDisplay.innerText = yearSelect?.value || 'Select Year';
            }
        }
    }

    tabs.forEach(tab => {
        tab.onclick = async () => {
            currentMode = tab.dataset.mode;
            updateUI();
            
            const originalHTML = tab.innerHTML;
            tab.innerHTML = `<span class="material-symbols-outlined text-[13px] animate-spin mr-1 align-middle" style="font-size:13px; line-height:1;">sync</span>${originalHTML}`;
            tab.disabled = true;
            
            await new Promise(resolve => setTimeout(resolve, 50));
            
            try {
                await renderReport();
            } finally {
                tab.innerHTML = originalHTML;
                tab.disabled = false;
            }
        };
    });

    // Navigation Logic
    if (btnPrev) btnPrev.onclick = () => navigate(-1);
    if (btnNext) btnNext.onclick = () => navigate(1);

    function navigate(direction) {
        if (currentMode === 'date' && dateInput) {
            const d = new Date(dateInput.value);
            d.setDate(d.getDate() + direction);
            dateInput.value = d.toISOString().split('T')[0];
        } else if (currentMode === 'month' && monthSelect) {
            const idx = monthSelect.selectedIndex;
            const nextIdx = idx - direction; // Months are usually desc, so -direction to go "next/prev" logically
            if (nextIdx >= 0 && nextIdx < monthSelect.options.length) {
                monthSelect.selectedIndex = nextIdx;
            }
        } else if (currentMode === 'year' && yearSelect) {
            const idx = yearSelect.selectedIndex;
            const nextIdx = idx - direction;
            if (nextIdx >= 0 && nextIdx < yearSelect.options.length) {
                yearSelect.selectedIndex = nextIdx;
            }
        }
        updateNavLabel();
        renderReport();
    }

    let _reportRenderSeq = 0;

    async function renderReport({ showLoader = true } = {}) {
        const renderSeq = ++_reportRenderSeq;
        if (showLoader) {
            setReportsCenterLoading(true, 'Loading Analytics', 'Syncing report metrics & insights...');
        }
        try {
        const isPrivacyActive = localStorage.getItem('biz_hide_values') === null ? true : localStorage.getItem('biz_hide_values') === 'true';
        const divisor = isPrivacyActive ? 2 : 1;

        const [entries, bankWithdrawals, bankAccounts, masterVillages, scopedDailyTxns] = await Promise.all([
            getEntries(),
            getWithdrawals(),
            getAccounts(),
            loadVillages().catch(() => []),
            getDailyTxnsForScope(currentMode).catch(() => [])
        ]);
        if (renderSeq !== _reportRenderSeq) return;
        const masterVillageMap = new Map();
        (masterVillages || []).forEach(v => {
            masterVillageMap.set(String(v.id), v);
        });
        const resolveMasterVillage = (vid) => {
            let cur = masterVillageMap.get(String(vid || ''));
            let hops = 0;
            while (cur && cur.mergedIntoId && masterVillageMap.has(String(cur.mergedIntoId)) && hops < 5) {
                cur = masterVillageMap.get(String(cur.mergedIntoId));
                hops++;
            }
            return cur || null;
        };
        const activeAccountIds = new Set(bankAccounts.map(a => String(a.id)));

        const searchInput = document.getElementById('report-search');
        const term = (searchInput?.value || '').toLowerCase().trim();
        const keywords = term.split(/\s+/).filter(k => k.length > 0);

        console.log(`[Reports Debug] Mode: ${currentMode}, Query: "${term}", Total DB Entries: ${entries.length}`);

        const scopeBounds = getDateBoundsForScope(currentMode);

        let filtered = entries.filter(e => {
            const desc = (e.description || '').toLowerCase();
            const cat = (e.category || '').toLowerCase();
            const dateStr = (e.date || '').toLowerCase();

            const searchableText = `${desc} ${cat} ${dateStr}`;
            const matchesSearch = keywords.length === 0 || keywords.every(keyword => searchableText.includes(keyword));
            if (!matchesSearch) return false;

            if (currentMode === 'overall') return true;
            if (scopeBounds.exact) return e.date === scopeBounds.exact;
            if (scopeBounds.start && scopeBounds.end) return Boolean(e.date && e.date >= scopeBounds.start && e.date <= scopeBounds.end);

            const entryDate = new Date(e.date);
            if (isNaN(entryDate)) return false;

            const y = entryDate.getFullYear();
            const m = entryDate.getMonth();
            const d = entryDate.getDate();

            if (currentMode === 'date' && dateInput) {
                const [selY, selM, selD] = dateInput.value.split('-').map(Number);
                return y === selY && (m + 1) === selM && d === selD;
            }

            if (currentMode === 'month' && monthSelect) {
                const [selMonthName, selYearStr] = (monthSelect.value || '').split(' ');
                const entryMonthName = entryDate.toLocaleString('default', { month: 'long' });
                return entryMonthName === selMonthName && y.toString() === selYearStr;
            }

            if (currentMode === 'year' && yearSelect) {
                return getFinancialYear(entryDate) === yearSelect.value;
            }
            return false;
        });

        const filterWithdrawals = (w) => {
            if (currentMode === 'overall') return true;
            if (scopeBounds.exact) return w.date === scopeBounds.exact;
            if (scopeBounds.start && scopeBounds.end) return Boolean(w.date && w.date >= scopeBounds.start && w.date <= scopeBounds.end);
            const wDate = new Date(w.date);
            if (isNaN(wDate)) return false;

            const y = wDate.getFullYear();
            const m = wDate.getMonth();
            const d = wDate.getDate();

            if (currentMode === 'date' && dateInput) {
                const [selY, selM, selD] = dateInput.value.split('-').map(Number);
                return y === selY && (m + 1) === selM && d === selD;
            }
            if (currentMode === 'month' && monthSelect) {
                const [selMonthName, selYearStr] = (monthSelect.value || '').split(' ');
                const wMonthName = wDate.toLocaleString('default', { month: 'long' });
                return wMonthName === selMonthName && y.toString() === selYearStr;
            }
            if (currentMode === 'year' && yearSelect) {
                return getFinancialYear(wDate) === yearSelect.value;
            }
            return false;
        };

        const filteredWithdrawals = bankWithdrawals
            .filter(w => activeAccountIds.has(String(w.accountId)))
            .filter(filterWithdrawals);

        // --- Daily Transaction Analytics Calculation ---
        // Scoped query only fetches active period (daily/month/FY) instead of downloading all 24k+ docs!
        let dailyTxns = scopedDailyTxns ? [...scopedDailyTxns] : [];
        if (scopeBounds.exact) {
            dailyTxns = dailyTxns.filter(t => t.date === scopeBounds.exact);
        } else if (scopeBounds.start && scopeBounds.end) {
            dailyTxns = dailyTxns.filter(t => t.date && t.date >= scopeBounds.start && t.date <= scopeBounds.end);
        }

        const txnStats = dailyTxns.reduce((acc, t) => {
            const type = t.type;
            if (!acc[type]) acc[type] = { count: 0, amount: 0, charges: 0 };
            acc[type].count++;
            acc[type].amount += parseFloat(t.amount || 0);
            acc[type].charges += parseFloat(t.charges || 0);
            acc.totalAmount += parseFloat(t.amount || 0);
            if (type !== 'SETTLEMENT' && type !== 'DAILY_EXPENSE' && type !== 'GOLD_SIP') {
                acc.totalCharges += parseFloat(t.charges || 0);
                if (type === 'PROCESSING_FEE' || type === 'INTEREST_INCOME') {
                    acc.totalCharges += parseFloat(t.amount || 0);
                }
            }
            acc.totalCount++;
            return acc;
        }, { totalAmount: 0, totalCharges: 0, totalCount: 0 });


        console.log(`[Reports Debug] Filtered Count: ${filtered.length}`);

        // Sort by date ASC for running balance (same as Dashboard)
        filtered.sort((a, b) => new Date(a.date) - new Date(b.date));

        // --- Use same running-balance formula as Dashboard ---
        // We need ALL entries sorted ASC to compute the running balance correctly,
        // then we pick only the filtered ones for aggregation.
        const allEntries = await getEntries();
        allEntries.sort((a, b) => new Date(a.date) - new Date(b.date));

        // Build a map of date -> dailyIncome using running balance on ALL entries
        let runningBalance = 0;
        const dailyIncomeMap = {};
        // Sort strictly chronologically to ensure accurate running balance calculation
        allEntries.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

        allEntries.forEach(e => {
            const details = e.details || {};
            const cash = parseFloat(details.cash) || 0;
            const online = parseFloat(details.online) || 0;
            const roinet = parseFloat(details.roinet) || 0;
            const jio = parseFloat(details.jio) || 0;
            const go2sms = parseFloat(details.go2sms) || 0;
            const crgbBc = parseFloat(details.crgb_bc) || parseFloat(details.go2sms) || 0;
            const credit = parseFloat(details.credit) || 0;
            const pending = parseFloat(details.pending) || 0;
            const damages = parseFloat(details.damages) || 0;
            const deposit = parseFloat(details.deposit) || 0;

            const tcf = cash + online + roinet + jio + (crgbBc || go2sms) + credit + pending + damages - deposit;
            const cap = parseFloat(e.capital) || parseFloat(e.capitalAdd) || 0;
            const wit = parseFloat(details.withdrawal) || parseFloat(e.withdrawal) || 0;
            const exp = parseFloat(e.expense) || 0;

            const baseOpn = (e.openingBalance !== undefined && e.openingBalance > 0) ? parseFloat(e.openingBalance) : runningBalance;
            const opn = baseOpn + cap;
            const displayTotalBase = tcf + exp;
            const dailyInc = Math.max(0, displayTotalBase - opn);
            const netFlow = displayTotalBase - exp;
            const cls = netFlow - wit;
            runningBalance = cls;

            dailyIncomeMap[e.date] = { inc: dailyInc, exp, cap };
        });

        // Find cumulative capital up to the latest date in the filtered view
        let maxFilteredDate = 0;
        if (filtered.length > 0) {
            filtered.forEach(e => {
                const ts = new Date(e.date).getTime();
                if (ts > maxFilteredDate) maxFilteredDate = ts;
            });
        }

        let totalCapitalAdd = 0;
        if (maxFilteredDate > 0) {
            allEntries.forEach(e => {
                if (new Date(e.date).getTime() <= maxFilteredDate) {
                    const mapped = dailyIncomeMap[e.date] || {};
                    totalCapitalAdd += (mapped.cap || 0);
                }
            });
        }

        // Now aggregate metrics only for filtered entries
        let peakDayIncome = -Infinity;
        let peakDayDate = "N/A";
        const monthTotals = {};
        const yearTotals = {};

        // Calculate Category Wise Expenses across both Entries and Daily Transactions to ensure real-time accuracy
        const dtxnCatByDate = {};
        const providerStats = {
            'Airtel(Parsu)': { fees: 0, settlement: 0, volume: 0, count: 0, commission: 0 },
            'Airtel(Dalai)': { fees: 0, settlement: 0, volume: 0, count: 0, commission: 0 },
            'Roinet(Parsu)': { fees: 0, settlement: 0, volume: 0, count: 0, commission: 0 },
            'Roinet(Dalai)': { fees: 0, settlement: 0, volume: 0, count: 0, commission: 0 },
            'Crgb Bc': { fees: 0, settlement: 0, volume: 0, count: 0, commission: 0 },
            'SpiceMoney': { fees: 0, settlement: 0, volume: 0, count: 0, commission: 0 }
        };
        dailyTxns.forEach(t => {
            const date = t.date;
            if (!dtxnCatByDate[date]) {
                dtxnCatByDate[date] = { personal: 0, salary: 0, electricity: 0, rent: 0, bizDev: 0, settlement: 0, internet: 0, goldSip: 0, aadhaarPay: 0 };
            }
            const amt = parseFloat(t.amount || 0);
            const chg = parseFloat(t.charges || 0);
            const provChg = parseFloat(t.providerCharge || 0);
            if (t.type === 'GOLD_SIP') {
                dtxnCatByDate[date].goldSip += amt;
            } else if (t.type === 'SETTLEMENT' && chg > 0) {
                dtxnCatByDate[date].settlement += chg;
            } else if (t.type === 'AADHAAR_PAY' && provChg > 0) {
                dtxnCatByDate[date].aadhaarPay += provChg;
            } else if (t.type === 'DAILY_EXPENSE') {
                const note = (t.note || '').toUpperCase();
                if (note === 'PERSONAL EXPENSE') dtxnCatByDate[date].personal += amt;
                else if (note === 'SALARY EXPENSE') dtxnCatByDate[date].salary += amt;
                else if (note === 'ELECTRICITY EXPENSE') dtxnCatByDate[date].electricity += amt;
                else if (note === 'SHOP RENT EXPENSE') dtxnCatByDate[date].rent += amt;
                else if (note === 'BUSINESS DEVLOPMENT' || note === 'BUSINESS DEVELOPMENT') dtxnCatByDate[date].bizDev += amt;
                else if (note === 'SETTLEMENT CHARGES') dtxnCatByDate[date].settlement += amt;
                else if (note === 'INTERNET EXPENSE') dtxnCatByDate[date].internet += amt;
                else if (note === 'AADHAAR PAY CHARGES') dtxnCatByDate[date].aadhaarPay += amt;
            }

            // Provider Stats Calculation
            let prov = t.provider;
            if (prov === 'Spice money' || prov === 'Spicemoney') prov = 'SpiceMoney';
            if (prov === 'Crgb bc' || prov === 'CRGB BC') prov = 'Crgb Bc';

            if (prov && providerStats[prov] !== undefined) {
                if (t.type === 'SETTLEMENT') {
                    providerStats[prov].settlement += chg;
                } else if (t.type === 'DAILY_EXPENSE' && (t.note || '').toUpperCase() === 'SETTLEMENT CHARGES') {
                    providerStats[prov].settlement += amt;
                } else if (t.type === 'CSP_COMMISSION') {
                    providerStats[prov].commission += (amt + chg);
                } else {
                    if (chg > 0 && t.chargesAccount !== 'Expense') {
                        providerStats[prov].fees += chg;
                    }
                    if (amt > 0 && t.type !== 'DAILY_EXPENSE') {
                        providerStats[prov].volume += amt;
                        providerStats[prov].count += 1;
                    }
                }
            }
        });

        const allReportDates = new Set([...filtered.map(e => e.date), ...Object.keys(dtxnCatByDate)]);
        const entryByDate = {};
        filtered.forEach(e => { entryByDate[e.date] = e; });

        const realTimeCategories = { personal: 0, salary: 0, electricity: 0, rent: 0, bizDev: 0, settlement: 0, internet: 0, goldSip: 0, aadhaarPay: 0 };
        allReportDates.forEach(d => {
            const entryDet = (entryByDate[d] && entryByDate[d].details) ? entryByDate[d].details : {};
            const dtxnDet = dtxnCatByDate[d] || {};
            realTimeCategories.personal += Math.max(parseFloat(entryDet.personal_expense) || 0, dtxnDet.personal || 0);
            realTimeCategories.salary += Math.max(parseFloat(entryDet.salary_expense) || 0, dtxnDet.salary || 0);
            realTimeCategories.electricity += Math.max(parseFloat(entryDet.electricity_expense) || 0, dtxnDet.electricity || 0);
            realTimeCategories.rent += Math.max(parseFloat(entryDet.shop_rent_expense) || 0, dtxnDet.rent || 0);
            realTimeCategories.bizDev += Math.max(parseFloat(entryDet.business_development) || 0, dtxnDet.bizDev || 0);
            realTimeCategories.settlement += Math.max(parseFloat(entryDet.settlement_charges) || 0, dtxnDet.settlement || 0);
            realTimeCategories.internet += Math.max(parseFloat(entryDet.internet_expense) || 0, dtxnDet.internet || 0);
            realTimeCategories.goldSip += Math.max(parseFloat(entryDet.gold_sip) || 0, dtxnDet.goldSip || 0);
            realTimeCategories.aadhaarPay += Math.max(parseFloat(entryDet['Aadhaar Pay Charges']) || 0, dtxnDet.aadhaarPay || 0);
        });

        const totals = filtered.reduce((acc, e) => {
            const mapped = dailyIncomeMap[e.date] || {};
            const inc = mapped.inc || 0;
            const exp = mapped.exp || parseFloat(e.expense) || 0;
            acc.income += inc;
            acc.expense += exp;
            acc.profit += (inc - exp);
            acc.periodCap += (parseFloat(e.capital) || parseFloat(e.capitalAdd) || 0);

            const details = e.details || {};
            acc.withdrawal += (parseFloat(details.withdrawal) || parseFloat(e.withdrawal) || 0);

            if (inc > peakDayIncome) {
                peakDayIncome = inc;
                peakDayDate = new Date(e.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
            }

            const mKey = new Date(e.date).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
            monthTotals[mKey] = (monthTotals[mKey] || 0) + inc;

            const dt = new Date(e.date);
            const yStart = dt.getMonth() < 3 ? dt.getFullYear() - 1 : dt.getFullYear();
            const yKey = `FY ${yStart}-${(yStart + 1).toString().slice(-2)}`;
            yearTotals[yKey] = (yearTotals[yKey] || 0) + inc;

            return acc;
        }, {
            income: 0,
            expense: 0,
            profit: 0,
            periodCap: 0,
            withdrawal: 0,
            categories: realTimeCategories,
            providerStats: providerStats
        });

        // Aggregate Bank Withdrawal Methods
        const withdrawalMethods = filteredWithdrawals.reduce((acc, w) => {
            const method = w.method || 'Other';
            const amt = parseFloat(w.amount) || 0;
            if (method.includes('Cheque')) acc.cheque += amt;
            else if (method.includes('ATM QR Code')) acc.qr += amt;
            else if (method.includes('ATM Inside Branch')) acc.inside += amt;
            else if (method.includes('ATM')) acc.atm += amt;
            else if (method.includes('Yono')) acc.yono += amt;
            else acc.other += amt;
            return acc;
        }, { cheque: 0, qr: 0, inside: 0, atm: 0, yono: 0, other: 0 });

        console.log(`[Reports Debug] Resulting Totals:`, totals);

        // Averages
        const daysCount = filtered.length || 1;
        const avgIncome = totals.income / daysCount;
        const avgExpense = totals.expense / daysCount;
        const avgProfit = totals.profit / daysCount;

        // ROI
        const roi = totalCapitalAdd > 0 ? (totals.profit / totalCapitalAdd) * 100 : 0;

        // Peak Month
        let peakMonthName = "N/A";
        let maxMonthIncome = -Infinity;
        Object.entries(monthTotals).forEach(([m, val]) => {
            if (val > maxMonthIncome) {
                maxMonthIncome = val;
                peakMonthName = m;
            }
        });

        // Peak Year
        let peakYearName = "N/A";
        let maxYearIncome = -Infinity;
        Object.entries(yearTotals).forEach(([y, val]) => {
            if (val > maxYearIncome) {
                maxYearIncome = val;
                peakYearName = y;
            }
        });

        // Growth Rate
        let growthRate = 0;
        if (filtered.length >= 4) {
            const midpoint = Math.floor(filtered.length / 2);
            const latestHalf = filtered.slice(0, midpoint).reduce((s, x) => s + (parseFloat(x.income) || 0), 0);
            const earlierHalf = filtered.slice(midpoint).reduce((s, x) => s + (parseFloat(x.income) || 0), 0);
            if (earlierHalf > 0) growthRate = ((latestHalf - earlierHalf) / earlierHalf) * 100;
        }

        // Update UI
        const updateText = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = val; };
        updateText('summary-avg-income', formatCurrency(avgIncome));
        updateText('summary-avg-expense', formatCurrency(avgExpense));
        updateText('summary-avg-profit', formatCurrency(avgProfit));
        updateText('summary-roi', roi.toFixed(1) + '%');
        updateText('summary-peak-day', peakDayDate);
        updateText('summary-peak-month', peakMonthName);
        updateText('summary-growth-rate', (growthRate >= 0 ? '+' : '') + growthRate.toFixed(1) + '%');
        updateText('summary-net-profit', formatCurrency(totals.profit));

        // New Total Metrics Row
        updateText('summary-total-income', formatCurrency(totals.income));
        updateText('summary-total-expense', formatCurrency(totals.expense));
        updateText('summary-total-profit', formatCurrency(totals.profit));
        updateText('summary-entries-count', filtered.length);
        updateText('summary-period-capital', formatCurrency(totals.periodCap));
        updateText('summary-total-capital', formatCurrency(totalCapitalAdd));
        updateText('summary-peak-year', peakYearName);
        updateText('summary-total-withdrawal', formatCurrency(totals.withdrawal));

        // Update Daily Transaction Analytics UI dynamically
        const reportsSummaryArea = document.getElementById('reports-summary-badges-area');
        if (reportsSummaryArea) {
            reportsSummaryArea.innerHTML = '';

            const excludedTypes = ['FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'ADMIN_DEPOSIT', 'ADMIN_WITHDRAWAL', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'JIO_RECHARGE', 'GOLD_SIP', 'DAMAGED_CURRENCY', 'DAMAGED_RECOVERY', 'CUST_MONEY_IN', 'CUST_MONEY_OUT', 'DAILY_EXPENSE', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'SETTLEMENT', 'PENDING_ADD', 'PENDING_REMOVE', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT'];
            const includedVolumeTypes = ['AEPS', 'MATM', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'AADHAAR_PAY'];

            const countableTxns = dailyTxns.filter(t => !excludedTypes.includes(t.type));
            const volumeTxns = dailyTxns.filter(t => includedVolumeTypes.includes(t.type));

            const totalPeriodAmount = volumeTxns.reduce((sum, t) => sum + parseFloat(t.amount || 0), 0);
            const totalPeriodCharges = countableTxns.reduce((sum, t) => sum + parseFloat(t.charges || 0), 0);

            MASTER_TXN_TYPES.forEach(config => {
                let count = 0;
                let amount = 0;
                let fees = 0;

                if (config.type === 'ALL') {
                    count = countableTxns.length;
                    amount = totalPeriodAmount;
                    fees = totalPeriodCharges;
                } else if (config.type === 'PENDING') {
                    const sAdd = txnStats['PENDING_ADD'] || { count: 0, amount: 0, charges: 0 };
                    const sRem = txnStats['PENDING_REMOVE'] || { count: 0, amount: 0, charges: 0 };
                    count = sAdd.count + sRem.count;
                    amount = sAdd.amount - sRem.amount;
                    fees = sAdd.charges + sRem.charges;
                } else {
                    const s = txnStats[config.type] || { count: 0, amount: 0, charges: 0 };
                    count = s.count;
                    amount = s.amount;
                    fees = s.charges;
                }

                const card = document.createElement('div');
                card.className = `flex items-center justify-between p-2.5 rounded-2xl bg-gradient-to-br from-white to-slate-50 dark:from-slate-800 dark:to-slate-900 border border-slate-200 dark:border-white/10 hover:border-slate-300 dark:hover:border-white/20 shadow-sm transition-all group select-none relative overflow-hidden`;
                
                card.innerHTML = `
                    <div class="absolute left-0 top-0 bottom-0 w-1.5 ${config.borderLeft || 'bg-primary'}"></div>
                    <div class="flex items-center gap-2 pl-2 w-full">
                        <div class="size-8 rounded-xl ${config.bg} ${config.text} flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform">
                            <span class="material-symbols-outlined text-base">${config.icon}</span>
                        </div>
                        <div class="flex flex-col flex-1 min-w-0">
                            <div class="flex items-center justify-between gap-1 w-full">
                                <span class="text-[11px] font-black uppercase text-slate-800 dark:text-slate-200 truncate leading-none">${config.label}</span>
                                <span class="px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-white/10 text-[9px] font-extrabold text-slate-600 dark:text-slate-300 leading-none shrink-0">${count}</span>
                            </div>
                            <div class="flex flex-wrap items-baseline justify-between gap-x-1 gap-y-0.5 mt-1">
                                <span class="text-xs font-black text-slate-900 dark:text-white">${amount < 0 ? '-' : ''}₹${Math.round(Math.abs(amount / divisor)).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span>
                                <span class="text-[9px] font-bold ${config.type === 'ALL' ? 'text-amber-500' : 'text-emerald-600 dark:text-emerald-400'} italic shrink-0">F: ₹${Math.round(fees / divisor).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span>
                            </div>
                        </div>
                    </div>
                `;
                reportsSummaryArea.appendChild(card);
            });
        }



        const totalChargesEl = document.getElementById('summary-txn-total-charges');
        if (totalChargesEl) totalChargesEl.innerText = formatCurrency(txnStats.totalCharges / divisor);

        // Render Income Distribution Pie Chart
        const pieCanvas = document.getElementById('incomeDistributionChart');
        if (pieCanvas && typeof Chart !== 'undefined') {
            let aepsVol = 0, aepsFee = 0;
            let matmVol = 0, matmFee = 0;
            let depVol = 0, depFee = 0;
            let witVol = 0, witFee = 0;
            let apVol = 0, apFee = 0;
            let qwVol = 0, qwFee = 0;
            let adVol = 0, adFee = 0;
            let otherVol = 0, otherFee = 0;

            const excludedIncomeTypes = ['DAILY_EXPENSE', 'SETTLEMENT', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT'];

            Object.keys(txnStats).forEach(type => {
                if (type === 'totalCharges' || type === 'totalAmount') return;
                const stat = txnStats[type];
                if (type === 'AEPS') {
                    aepsVol += stat.amount; aepsFee += stat.charges;
                } else if (type === 'MATM') {
                    matmVol += stat.amount; matmFee += stat.charges;
                } else if (type === 'AADHAAR_PAY') {
                    apVol += stat.amount; apFee += stat.charges;
                } else if (type === 'QR_WITHDRAWAL') {
                    qwVol += stat.amount; qwFee += stat.charges;
                } else if (type === 'AADHAAR_DEPOSIT') {
                    adVol += stat.amount; adFee += stat.charges;
                } else if (['DEPOSIT', 'FREE_DEPOSIT', 'ADMIN_DEPOSIT'].includes(type)) {
                    depVol += stat.amount; depFee += stat.charges;
                } else if (['WITHDRAWAL', 'FREE_WITHDRAWAL', 'ADMIN_WITHDRAWAL'].includes(type)) {
                    witVol += stat.amount; witFee += stat.charges;
                } else if (!excludedIncomeTypes.includes(type)) {
                    // All other income-generating types
                    if (stat.charges > 0) {
                        otherVol += stat.amount;
                        otherFee += stat.charges;
                    }
                }
            });

            if (window._incomePieChart) {
                window._incomePieChart.destroy();
            }

            const totalIncomeGenerated = aepsFee + matmFee + depFee + witFee + apFee + qwFee + adFee + otherFee;
            const incomeDistTotalEl = document.getElementById('income-dist-total');
            if(incomeDistTotalEl) incomeDistTotalEl.innerText = formatCurrency(totalIncomeGenerated);

            const distData = [
                { label: 'AEPS', fee: aepsFee, vol: aepsVol, color: '#3b82f6' },
                { label: 'MATM', fee: matmFee, vol: matmVol, color: '#10b981' },
                { label: 'Deposit', fee: depFee, vol: depVol, color: '#8b5cf6' },
                { label: 'Withdrawal', fee: witFee, vol: witVol, color: '#f59e0b' },
                { label: 'Aadhaar Pay', fee: apFee, vol: apVol, color: '#ec4899' },
                { label: 'QR Withdrawal', fee: qwFee, vol: qwVol, color: '#06b6d4' },
                { label: 'Aadhaar Deposit', fee: adFee, vol: adVol, color: '#14b8a6' },
                { label: 'Other', fee: otherFee, vol: otherVol, color: '#64748b' }
            ].sort((a,b) => b.fee - a.fee);

            const incomeDistTable = document.getElementById('income-dist-table');
            if (incomeDistTable) {
                incomeDistTable.innerHTML = distData.map(bin => {
                    const pct = totalIncomeGenerated > 0 ? ((bin.fee / totalIncomeGenerated) * 100).toFixed(1) : '0.0';
                    return `
                        <tr class="hover:bg-primary/5 transition-colors group">
                            <td class="py-2 pr-3 font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-2">
                                <span class="size-2.5 rounded-full shrink-0" style="background-color: ${bin.color}"></span>
                                <span>${bin.label}</span>
                            </td>
                            <td class="py-2 px-3 text-right font-bold text-slate-600 dark:text-slate-400">${formatCurrency(bin.vol)}</td>
                            <td class="py-2 px-3 text-right font-bold text-slate-700 dark:text-slate-200">${formatCurrency(bin.fee)}</td>
                            <td class="py-2 pl-3 text-right font-black text-primary">${pct}%</td>
                        </tr>
                    `;
                }).join('');
            }

            const ctx = pieCanvas.getContext('2d');
            window._incomePieChart = new Chart(ctx, {
                type: 'doughnut',
                data: {
                    labels: distData.map(d => d.label),
                    datasets: [{
                        data: distData.map(d => d.fee),
                        volumes: distData.map(d => d.vol),
                        backgroundColor: distData.map(d => d.color),
                        borderWidth: 0,
                        hoverOffset: 4
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '70%',
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            backgroundColor: 'rgba(15, 23, 42, 0.9)',
                            titleFont: { family: "'Inter', sans-serif", size: 14 },
                            bodyFont: { family: "'Inter', sans-serif", size: 13 },
                            padding: 12,
                            callbacks: {
                                label: function(context) {
                                    const fee = context.raw || 0;
                                    const vol = context.dataset.volumes[context.dataIndex] || 0;
                                    const total = context.dataset.data.reduce((a, b) => a + b, 0);
                                    const percentage = total > 0 ? ((fee / total) * 100).toFixed(1) + '%' : '0%';
                                    return [
                                        ` Income (Fee): ₹${fee.toLocaleString('en-IN')} (${percentage})`,
                                        ` Volume: ₹${vol.toLocaleString('en-IN')}`
                                    ];
                                }
                            }
                        }
                    }
                }
            });
        }

        // Render Category Wise Expenses Table
        const categoryBody = document.getElementById('category-expense-body');
        if (categoryBody) {
            const catMap = [
                { label: 'Personal Expense', val: totals.categories.personal, icon: 'person', color: 'text-blue-500' },
                { label: 'Salary Expense', val: totals.categories.salary, icon: 'payments', color: 'text-emerald-500' },
                { label: 'Electricity Expense', val: totals.categories.electricity, icon: 'bolt', color: 'text-amber-500' },
                { label: 'Shop Rent Expense', val: totals.categories.rent, icon: 'store', color: 'text-purple-500' },
                { label: 'Business Development', val: totals.categories.bizDev, icon: 'trending_up', color: 'text-cyan-500' },
                { label: 'Settlement Charges', val: totals.categories.settlement, icon: 'price_check', color: 'text-indigo-500' },
                { label: 'Internet Expense', val: totals.categories.internet, icon: 'wifi', color: 'text-rose-500' },
                { label: 'Gold SIP', val: totals.categories.goldSip, icon: 'savings', color: 'text-amber-600' },
                { label: 'Aadhaar Pay Charges', val: totals.categories.aadhaarPay, icon: 'receipt', color: 'text-pink-500' }
            ];

            const totalCatExpense = Object.values(totals.categories).reduce((a, b) => a + b, 0);

            if (totalCatExpense === 0) {
                categoryBody.innerHTML = `
                    <tr>
                        <td colspan="2" class="px-6 py-10 text-center">
                            <div class="flex flex-col items-center gap-2 opacity-40">
                                <span class="material-symbols-outlined text-4xl">info</span>
                                <p class="text-sm font-medium">Data Not Available</p>
                            </div>
                        </td>
                    </tr>
                `;
            } else {
                categoryBody.innerHTML = catMap.map(cat => `
                    <tr class="hover:bg-primary/5 transition-colors group">
                        <td class="px-4 py-2">
                            <div class="flex items-center gap-3">
                                <div class="size-8 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center ${cat.color} group-hover:scale-110 transition-transform">
                                    <span class="material-symbols-outlined text-lg">${cat.icon}</span>
                                </div>
                                <span class="font-semibold text-slate-700 dark:text-slate-200">${cat.label}</span>
                            </div>
                        </td>
                        <td class="px-4 py-2 text-right font-black italic text-slate-900 dark:text-white">
                            ${formatCurrency(cat.val)}
                        </td>
                    </tr>
                `).join('');
            }
        }

        // Render Withdrawal Methods Table
        const methodBody = document.getElementById('method-withdrawal-body');
        if (methodBody) {
            const methodMap = [
                { label: 'Self Cheque', val: withdrawalMethods.cheque, icon: 'receipt_long', color: 'text-purple-500' },
                { label: 'ATM Withdrawal', val: withdrawalMethods.atm, icon: 'atm', color: 'text-blue-500' },
                { label: 'ATM QR Code', val: withdrawalMethods.qr, icon: 'qr_code_2', color: 'text-indigo-500' },
                { label: 'ATM Inside Branch', val: withdrawalMethods.inside, icon: 'apartment', color: 'text-amber-500' },
                { label: 'Yono Cash', val: withdrawalMethods.yono, icon: 'smartphone', color: 'text-pink-500' },
                { label: 'Other Branch Cash', val: withdrawalMethods.other, icon: 'account_balance', color: 'text-slate-500' }
            ];

            const totalMethodWithdrawal = Object.values(withdrawalMethods).reduce((a, b) => a + b, 0);

            if (totalMethodWithdrawal === 0) {
                methodBody.innerHTML = `
                    <tr>
                        <td colspan="2" class="px-6 py-10 text-center">
                            <div class="flex flex-col items-center gap-2 opacity-40">
                                <span class="material-symbols-outlined text-4xl">info</span>
                                <p class="text-sm font-medium">Data Not Available</p>
                            </div>
                        </td>
                    </tr>
                `;
            } else {
                methodBody.innerHTML = methodMap.map(m => `
                    <tr class="hover:bg-primary/5 transition-colors group">
                        <td class="px-4 py-2">
                            <div class="flex items-center gap-3">
                                <div class="size-8 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center ${m.color} group-hover:scale-110 transition-transform">
                                    <span class="material-symbols-outlined text-lg">${m.icon}</span>
                                </div>
                                <span class="font-semibold text-slate-700 dark:text-slate-200">${m.label}</span>
                            </div>
                        </td>
                        <td class="px-4 py-2 text-right font-black italic text-slate-900 dark:text-white">
                            ${formatCurrency(m.val)}
                        </td>
                    </tr>
                `).join('');
            }
        }

        // Render Provider Fees Table
        const providerFeesBody = document.getElementById('provider-fees-body');
        if (providerFeesBody && totals.providerStats) {
            const providerArr = Object.keys(totals.providerStats).map(name => ({
                name,
                fees: totals.providerStats[name].fees,
                settlement: totals.providerStats[name].settlement,
                volume: totals.providerStats[name].volume,
                count: totals.providerStats[name].count,
                commission: totals.providerStats[name].commission,
                net: totals.providerStats[name].fees + totals.providerStats[name].commission - totals.providerStats[name].settlement
            })).sort((a, b) => b.net - a.net);

            const hasData = providerArr.some(p => p.fees > 0 || p.settlement > 0 || p.volume > 0 || p.count > 0 || p.commission > 0);

            if (!hasData) {
                providerFeesBody.innerHTML = `
                    <tr>
                        <td colspan="6" class="px-6 py-10 text-center">
                            <div class="flex flex-col items-center gap-2 opacity-40">
                                <span class="material-symbols-outlined text-4xl">info</span>
                                <p class="text-sm font-medium">Data Not Available</p>
                            </div>
                        </td>
                    </tr>
                `;
            } else {
                providerFeesBody.innerHTML = providerArr.map(p => `
                    <tr class="hover:bg-primary/5 transition-colors group">
                        <td class="px-4 py-2 font-semibold text-slate-700 dark:text-slate-200">
                            ${p.name}
                        </td>
                        <td class="px-4 py-2 text-right font-semibold text-slate-700 dark:text-slate-200">
                            ${formatCurrency(p.volume)}
                        </td>
                        <td class="px-4 py-2 text-right font-semibold text-slate-700 dark:text-slate-200">
                            ${p.count.toLocaleString('en-IN')}
                        </td>
                        <td class="px-4 py-2 text-right font-black italic text-emerald-600 dark:text-emerald-400">
                            ${formatCurrency(p.fees)}
                        </td>
                        <td class="px-4 py-2 text-right font-black italic text-purple-600 dark:text-purple-400">
                            ${formatCurrency(p.commission)}
                        </td>
                        <td class="px-4 py-2 text-right font-black italic text-rose-600 dark:text-rose-400">
                            ${formatCurrency(p.settlement)}
                        </td>
                        <td class="px-4 py-2 text-right font-black italic text-indigo-600 dark:text-indigo-400">
                            ${formatCurrency(p.net)}
                        </td>
                    </tr>
                `).join('');

                // Add Total Row
                const totalVol = providerArr.reduce((sum, p) => sum + p.volume, 0);
                const totalCnt = providerArr.reduce((sum, p) => sum + p.count, 0);
                const totalFee = providerArr.reduce((sum, p) => sum + p.fees, 0);
                const totalCommission = providerArr.reduce((sum, p) => sum + p.commission, 0);
                const totalSettlement = providerArr.reduce((sum, p) => sum + p.settlement, 0);
                const totalNet = providerArr.reduce((sum, p) => sum + p.net, 0);

                providerFeesBody.innerHTML += `
                    <tr class="bg-primary/5 dark:bg-primary/10 border-t border-primary/20 group">
                        <td class="px-4 py-3 font-black text-slate-800 dark:text-slate-100 uppercase tracking-widest text-xs">
                            Total
                        </td>
                        <td class="px-4 py-3 text-right font-black text-slate-800 dark:text-slate-100">
                            ${formatCurrency(totalVol)}
                        </td>
                        <td class="px-4 py-3 text-right font-black text-slate-800 dark:text-slate-100">
                            ${totalCnt.toLocaleString('en-IN')}
                        </td>
                        <td class="px-4 py-3 text-right font-black italic text-emerald-600 dark:text-emerald-400">
                            ${formatCurrency(totalFee)}
                        </td>
                        <td class="px-4 py-3 text-right font-black italic text-purple-600 dark:text-purple-400">
                            ${formatCurrency(totalCommission)}
                        </td>
                        <td class="px-4 py-3 text-right font-black italic text-rose-600 dark:text-rose-400">
                            ${formatCurrency(totalSettlement)}
                        </td>
                        <td class="px-4 py-3 text-right font-black italic text-indigo-600 dark:text-indigo-400">
                            ${formatCurrency(totalNet)}
                        </td>
                    </tr>
                `;
            }
        }

        // Render Top Villages Table (grouped by unique Village ID for Master villages, preserving historical unlinked addresses)
        const topVillagesBody = document.getElementById('top-villages-body');
        if (topVillagesBody) {
            const villageCounts = {};
            dailyTxns.forEach(t => {
                const hasVid = Boolean(t.villageId && String(t.villageId).trim() !== '');
                const hasAddr = Boolean(t.address && String(t.address).trim() !== '');
                if (!hasVid && !hasAddr) return;

                let groupKey = '';
                let displayName = '';
                if (hasVid) {
                    const resolved = resolveMasterVillage(t.villageId);
                    groupKey = `vid:${resolved ? resolved.id : String(t.villageId).trim()}`;
                    displayName = resolved ? resolved.name : formatVillageTitleCase(t.address || 'Unknown Village');
                } else {
                    const norm = normalizeVillageName(t.address);
                    if (!norm) return;
                    groupKey = `addr:${norm}`;
                    displayName = formatVillageTitleCase(t.address);
                }

                const amt = parseFloat(t.amount) || 0;
                const chg = parseFloat(t.charges) || 0;

                if (!villageCounts[groupKey]) {
                    villageCounts[groupKey] = {
                        name: displayName,
                        count: 0,
                        volume: 0,
                        fees: 0,
                        aepsCount: 0,
                        matmCount: 0,
                        depositCount: 0,
                        withdrawCount: 0
                    };
                }
                villageCounts[groupKey].count++;
                villageCounts[groupKey].volume += amt;
                villageCounts[groupKey].fees += chg;

                if (t.type === 'AEPS') villageCounts[groupKey].aepsCount++;
                else if (t.type === 'MATM') villageCounts[groupKey].matmCount++;
                else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT'].includes(t.type)) villageCounts[groupKey].depositCount++;
                else if (['WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL'].includes(t.type)) villageCounts[groupKey].withdrawCount++;
            });
            // Calculate total customers across all valid villages
            const totalValidCustomers = Object.values(villageCounts).reduce((sum, v) => sum + v.count, 0);

            // Sort to array
            const allVillages = Object.values(villageCounts).sort((a, b) => b.count - a.count);
            
            const top20 = allVillages.slice(0, 20);
            const remaining = allVillages.slice(20);
            
            if (remaining.length > 0) {
                const othersData = remaining.reduce((acc, curr) => {
                    acc.count += curr.count;
                    acc.volume += curr.volume;
                    acc.fees += curr.fees;
                    acc.aepsCount += curr.aepsCount;
                    acc.matmCount += curr.matmCount;
                    acc.depositCount += curr.depositCount;
                    acc.withdrawCount += curr.withdrawCount;
                    return acc;
                }, { count: 0, volume: 0, fees: 0, aepsCount: 0, matmCount: 0, depositCount: 0, withdrawCount: 0 });
                
                top20.push({
                    name: 'Others',
                    ...othersData
                });
            }
            
            const sortedVillages = top20.map(data => ({
                name: data.name,
                count: data.count,
                totalPct: totalValidCustomers > 0 ? Math.round((data.count / totalValidCustomers) * 100) : 0,
                volume: data.volume,
                fees: data.fees,
                aepsPct: data.count > 0 ? Math.round((data.aepsCount / data.count) * 100) : 0,
                matmPct: data.count > 0 ? Math.round((data.matmCount / data.count) * 100) : 0,
                depositPct: data.count > 0 ? Math.round((data.depositCount / data.count) * 100) : 0,
                withdrawPct: data.count > 0 ? Math.round((data.withdrawCount / data.count) * 100) : 0
            }));
            
            if (sortedVillages.length === 0) {
                topVillagesBody.innerHTML = `
                    <tr>
                        <td colspan="10" class="px-6 py-10 text-center">
                            <div class="flex flex-col items-center gap-2 opacity-40">
                                <span class="material-symbols-outlined text-4xl">info</span>
                                <p class="text-sm font-medium">Data Not Available</p>
                            </div>
                        </td>
                    </tr>
                `;
            } else {
                topVillagesBody.innerHTML = sortedVillages.map((v, idx) => `
                    <tr class="hover:bg-primary/5 transition-colors group">
                        <td class="px-4 py-2 font-bold text-slate-500 w-12 text-center">${idx + 1}</td>
                        <td class="px-4 py-2 font-semibold text-slate-700 dark:text-slate-200">
                            ${v.name}
                        </td>
                        <td class="px-4 py-2 text-right font-black text-emerald-600 dark:text-emerald-400">
                            ${v.count}
                        </td>
                        <td class="px-4 py-2 text-right font-semibold text-slate-500 dark:text-slate-400">
                            ${v.totalPct}%
                        </td>
                        <td class="px-4 py-2 text-right font-bold text-slate-600 dark:text-slate-300">
                            ${formatCurrency(v.volume)}
                        </td>
                        <td class="px-4 py-2 text-right font-bold text-rose-600 dark:text-rose-400">
                            ${formatCurrency(v.fees)}
                        </td>
                        <td class="px-4 py-2 text-center font-semibold text-slate-500 dark:text-slate-400">
                            ${v.aepsPct}%
                        </td>
                        <td class="px-4 py-2 text-center font-semibold text-slate-500 dark:text-slate-400">
                            ${v.matmPct}%
                        </td>
                        <td class="px-4 py-2 text-center font-semibold text-slate-500 dark:text-slate-400">
                            ${v.depositPct}%
                        </td>
                        <td class="px-4 py-2 text-center font-semibold text-slate-500 dark:text-slate-400">
                            ${v.withdrawPct}%
                        </td>
                    </tr>
                `).join('');
            }
        }

        // Render Top Customers Table (Top 20 Repeated)
        const topCustomersBody = document.getElementById('top-customers-body');
        if (topCustomersBody) {
            const customerCounts = {};
            const nonCustomerTypes = ['DAILY_EXPENSE', 'SETTLEMENT', 'GOLD_SIP', 'CSP_COMMISSION', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT', 'PENDING_ADD', 'PENDING_REMOVE'];
            
            dailyTxns.forEach(t => {
                if (t.note && t.note.trim() !== '' && !nonCustomerTypes.includes(t.type) && parseFloat(t.charges || 0) > 0) {
                    // Normalize the customer name to group effectively
                    const rawName = t.note.trim().toLowerCase();
                    const nameWords = rawName.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1));
                    const normalizedName = nameWords.join(' ');
                    
                    // Resolve Village Master name via villageId first, preserving historical raw address
                    const resolvedVillage = t.villageId ? resolveMasterVillage(t.villageId) : null;
                    const normalizedAddress = resolvedVillage ? resolvedVillage.name : formatVillageTitleCase(t.address || '');
                    const villageKeyPart = resolvedVillage ? `vid:${resolvedVillage.id}` : normalizeVillageName(t.address || '');

                    const key = `${normalizedName} | ${villageKeyPart}`;
                    
                    const amt = parseFloat(t.amount) || 0;
                    const chg = parseFloat(t.charges) || 0;
                    
                    if (!customerCounts[key]) {
                        customerCounts[key] = { 
                            name: normalizedName,
                            address: normalizedAddress,
                            count: 0, 
                            volume: 0, 
                            fees: 0
                        };
                    }
                    customerCounts[key].count++;
                    customerCounts[key].volume += amt;
                    customerCounts[key].fees += chg;
                }
            });
            
            // Sort by visits/transactions count descending
            const sortedCustomers = Object.values(customerCounts).sort((a, b) => b.count - a.count);
            const top20Customers = sortedCustomers.slice(0, 20);
            
            if (top20Customers.length === 0) {
                topCustomersBody.innerHTML = `
                    <tr>
                        <td colspan="6" class="px-6 py-10 text-center">
                            <div class="flex flex-col items-center gap-2 opacity-40">
                                <span class="material-symbols-outlined text-4xl">info</span>
                                <p class="text-sm font-medium">Data Not Available</p>
                            </div>
                        </td>
                    </tr>
                `;
            } else {
                topCustomersBody.innerHTML = top20Customers.map((c, idx) => `
                    <tr class="hover:bg-primary/5 transition-colors group">
                        <td class="px-4 py-2 font-bold text-slate-500 w-12 text-center">${idx + 1}</td>
                        <td class="px-4 py-2 font-semibold text-slate-700 dark:text-slate-200">
                            ${c.name}
                        </td>
                        <td class="px-4 py-2 text-slate-500 dark:text-slate-400 font-medium">
                            ${c.address || '<span class="text-slate-400 italic text-xs">Not Specified</span>'}
                        </td>
                        <td class="px-4 py-2 text-right font-black text-indigo-600 dark:text-indigo-400">
                            ${c.count}
                        </td>
                        <td class="px-4 py-2 text-right font-bold text-slate-600 dark:text-slate-300">
                            ${formatCurrency(c.volume)}
                        </td>
                        <td class="px-4 py-2 text-right font-bold text-rose-600 dark:text-rose-400">
                            ${formatCurrency(c.fees)}
                        </td>
                    </tr>
                `).join('');
        }
        }


        // â”€â”€â”€ Transaction Amount Distribution Pie Chart â”€â”€â”€
        const amountDistCanvas = document.getElementById('amount-dist-chart');
        const amountDistTable = document.getElementById('amount-dist-table');
        const amountDistTotalEl = document.getElementById('amount-dist-total');

        if (amountDistCanvas && amountDistTable && typeof Chart !== 'undefined') {
            const distBins = [
                { label: '₹1 - ₹500', min: 1, max: 500, count: 0, total: 0, fees: 0, color: '#f43f5e' },
                { label: '₹501 - ₹1,000', min: 501, max: 1000, count: 0, total: 0, fees: 0, color: '#fb7185' },
                { label: '₹1,001 - ₹2,000', min: 1001, max: 2000, count: 0, total: 0, fees: 0, color: '#f97316' },
                { label: '₹2,001 - ₹3,000', min: 2001, max: 3000, count: 0, total: 0, fees: 0, color: '#eab308' },
                { label: '₹3,001 - ₹5,000', min: 3001, max: 5000, count: 0, total: 0, fees: 0, color: '#22c55e' },
                { label: '₹5,001 - ₹10,000', min: 5001, max: 10000, count: 0, total: 0, fees: 0, color: '#06b6d4' },
                { label: '₹10,001 - ₹15,000', min: 10001, max: 15000, count: 0, total: 0, fees: 0, color: '#3b82f6' },
                { label: '₹15,001 - ₹20,000', min: 15001, max: 20000, count: 0, total: 0, fees: 0, color: '#6366f1' },
                { label: '₹20,001 - ₹50,000', min: 20001, max: 50000, count: 0, total: 0, fees: 0, color: '#a855f7' },
                { label: '₹50,001 - ₹1,00,000', min: 50001, max: 100000, count: 0, total: 0, fees: 0, color: '#ec4899' }
            ];

            const excludedDistTypes = ['DAILY_EXPENSE', 'SETTLEMENT', 'GOLD_SIP', 'CSP_COMMISSION', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'PENDING_ADD', 'PENDING_REMOVE'];
            
            let totalDistTxns = 0;

            dailyTxns.forEach(t => {
                if (!excludedDistTypes.includes(t.type)) {
                    const amt = parseFloat(t.amount) || 0;
                    const fee = parseFloat(t.charges) || 0;
                    if (amt >= 1) {
                        for (let bin of distBins) {
                            if (amt >= bin.min && amt <= bin.max) {
                                bin.count++;
                                bin.total += amt;
                                bin.fees += fee;
                                totalDistTxns++;
                                break;
                            }
                        }
                    }
                }
            });

            if (amountDistTotalEl) {
                amountDistTotalEl.innerText = totalDistTxns;
            }

            // Populate table
            amountDistTable.innerHTML = distBins.map(bin => {
                const pct = totalDistTxns > 0 ? ((bin.count / totalDistTxns) * 100).toFixed(1) : '0.0';
                return `
                    <tr class="hover:bg-primary/5 transition-colors group">
                        <td class="py-2 pr-3 font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-2">
                            <span class="size-2.5 rounded-full shrink-0" style="background-color: ${bin.color}"></span>
                            <span>${bin.label}</span>
                        </td>
                        <td class="py-2 px-3 text-center font-bold text-slate-600 dark:text-slate-400">${bin.count}</td>
                        <td class="py-2 px-3 text-right font-bold text-slate-700 dark:text-slate-200">${formatCurrency(bin.total)}</td>
                        <td class="py-2 px-3 text-right font-bold text-emerald-600 dark:text-emerald-400">${formatCurrency(bin.fees)}</td>
                        <td class="py-2 pl-3 text-right font-black text-primary">${pct}%</td>
                    </tr>
                `;
            }).join('');

            if (window._amountDistChart) {
                window._amountDistChart.destroy();
            }

            const ctx = amountDistCanvas.getContext('2d');
            window._amountDistChart = new Chart(ctx, {
                type: 'doughnut',
                data: {
                    labels: distBins.map(b => b.label),
                    datasets: [{
                        data: distBins.map(b => b.count),
                        totals: distBins.map(b => b.total),
                        backgroundColor: distBins.map(b => b.color),
                        borderWidth: 0,
                        hoverOffset: 6
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '70%',
                    plugins: {
                        legend: {
                            display: false
                        },
                        tooltip: {
                            backgroundColor: 'rgba(15, 23, 42, 0.9)',
                            titleFont: { family: "'Inter', sans-serif", size: 13, weight: '700' },
                            bodyFont: { family: "'Inter', sans-serif", size: 12 },
                            padding: 10,
                            cornerRadius: 8,
                            callbacks: {
                                label: function(context) {
                                    const count = context.raw || 0;
                                    const totalAmt = context.dataset.totals[context.dataIndex] || 0;
                                    const pct = totalDistTxns > 0 ? ((count / totalDistTxns) * 100).toFixed(1) + '%' : '0%';
                                    return [
                                        ` Transactions: ${count} (${pct})`,
                                        ` Total Amount: ₹${totalAmt.toLocaleString('en-IN')}`
                                    ];
                                }
                            }
                        }
                    }
                }
            });
        }


        // Calculate Reconciliation Totals for Cards
        // ONLY include dates that exist in system records AND start from 1st May 2026
        const systemDates = new Set(dailyTxns.map(t => t.date));
        const reconDates = [...new Set(filtered.map(e => e.date))]
            .filter(d => systemDates.has(d) && d >= '2026-05-01');

        let totalManualCash = 0;
        let totalSysCash = 0;
        let totalManualOnline = 0;
        let totalSysOnline = 0;
        let totalManualIncome = 0;
        let totalSysIncome = 0;

        // Fast O(N) maps to avoid nested loops during reconciliation
        const filteredByDateMap = new Map();
        filtered.forEach(ent => { if (ent.date && !filteredByDateMap.has(ent.date)) filteredByDateMap.set(ent.date, ent); });
        const allEntriesByDateMap = new Map();
        allEntries.forEach(ent => { if (ent.date && !allEntriesByDateMap.has(ent.date)) allEntriesByDateMap.set(ent.date, ent); });
        const dailyTxnsByDateMap = new Map();
        dailyTxns.forEach(t => {
            if (!t.date) return;
            if (!dailyTxnsByDateMap.has(t.date)) dailyTxnsByDateMap.set(t.date, []);
            dailyTxnsByDateMap.get(t.date).push(t);
        });

        reconDates.forEach(date => {
            const e = filteredByDateMap.get(date);
            if (!e) return;
            const det = e.details || {};
            const manualCash = parseFloat(det.cash || 0);
            const manualOnline = (parseFloat(det.online || 0) +
                parseFloat(det.roinet || 0) +
                parseFloat(det.go2sms || 0) +
                parseFloat(det.jio || 0) +
                parseFloat(det.pending || 0));

            // Use the pre-calculated daily income from the map
            const mapped = dailyIncomeMap[date] || {};
            totalManualIncome += (mapped.inc || 0);

            const dObj = new Date(date);
            dObj.setDate(dObj.getDate() - 1);
            const yDateStr = dObj.getFullYear() + '-' + String(dObj.getMonth() + 1).padStart(2, '0') + '-' + String(dObj.getDate()).padStart(2, '0');

            const yEntry = allEntriesByDateMap.get(yDateStr);
            const details = yEntry ? (yEntry.details || {}) : {};

            const yPendingFinance = (details.pending_finance !== undefined && details.pending_finance !== null && details.pending_finance !== '')
                ? (parseFloat(details.pending_finance) || 0)
                : Math.max(0, (parseFloat(details.pending) || 0) - getDailyOnlyPending(details));
            const balances = {
                cash: parseFloat(details.cash || 0),
                online: parseFloat(details.online || 0),
                roinet: parseFloat(details.roinet || 0),
                crgb: parseFloat(details.go2sms || 0),
                jio: parseFloat(details.jio || 0),
                pending: getDailyOnlyPending(details),
                pendingFinance: yPendingFinance
            };

            const dayTxns = dailyTxnsByDateMap.get(date) || [];
            dayTxns.forEach(t => {
                const amt = parseFloat(t.amount || 0);
                const chg = parseFloat(t.charges || 0);
                const provider = (t.provider || "").trim().toLowerCase();

                if (t.type !== 'SETTLEMENT') {
                    totalSysIncome += chg;
                    if (t.type === 'PROCESSING_FEE' || t.type === 'INTEREST_INCOME') {
                        totalSysIncome += amt;
                    }
                }

                // 1. Charges impact
                if (!['CSP_COMMISSION'].includes(t.type)) {
                    if (t.chargesType === 'Online') balances.online += chg;
                    else balances.cash += chg;
                }

                // 2. Transaction types logic matching main app
                if (['AEPS', 'MATM', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'ADMIN_WITHDRAWAL'].includes(t.type)) {
                    balances.cash -= amt;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet += amt;
                    } else if (provider.includes('crgb')) {
                        balances.crgb += amt;
                    } else if (provider.includes('jio')) {
                        balances.jio += amt;
                    } else {
                        balances.online += amt;
                    }
                } else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'ADMIN_DEPOSIT'].includes(t.type)) {
                    balances.cash += amt;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet -= amt;
                    } else if (provider.includes('crgb')) {
                        balances.crgb -= amt;
                    } else if (provider.includes('jio')) {
                        balances.jio -= amt;
                    } else {
                        balances.online -= amt;
                    }
                } else if (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(t.type)) {
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet -= amt;
                    } else if (provider.includes('crgb') || provider.includes('cgb')) {
                        balances.crgb -= amt;
                    } else {
                        balances.online -= amt;
                    }
                    if (t.chargesType === 'Online') balances.online += amt;
                    else balances.cash += amt;
                } else if (t.type === 'OPEN_ACCOUNT') {
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet -= amt;
                    }
                    if (t.chargesType === 'Online') balances.online += amt;
                    else balances.cash += amt;
                } else if (t.type === 'JIO_RECHARGE') {
                    balances.jio -= amt;
                    if (provider === 'cash') balances.cash += amt;
                    else balances.online += amt;
                } else if (t.type === 'JIO_TOPUP') {
                    balances.jio += (amt + chg);
                    balances.online -= amt;
                    if (t.chargesType === 'Online') balances.online -= chg;
                    else balances.cash -= chg;
                } else if (['CSP_COMMISSION'].includes(t.type)) {
                    if (provider.includes('crgb') || provider.includes('cgb')) {
                        balances.crgb += chg;
                    } else if (provider.includes('jio')) {
                        balances.jio += chg;
                    } else {
                        balances.roinet += chg;
                    }
                } else if (t.type === 'GOLD_SIP') {
                    balances.online -= amt;
                } else if (t.type === 'CREDIT_GIVEN') {
                    if (provider === 'cash') balances.cash -= amt;
                    else balances.online -= amt;
                } else if (t.type === 'CREDIT_RECEIVED') {
                    if (provider === 'cash') balances.cash += amt;
                    else balances.online += amt;
                } else if (t.type === 'CUST_MONEY_IN') {
                    if (provider === 'cash') balances.cash += amt;
                    else balances.online += amt;
                } else if (t.type === 'CUST_MONEY_OUT') {
                    if (provider === 'cash') balances.cash -= amt;
                    else balances.online -= amt;
                } else if (t.type === 'DAILY_EXPENSE') {
                    if (provider === 'cash') balances.cash -= amt;
                    else balances.online -= amt;
                } else if (t.type === 'DAMAGED_CURRENCY') {
                    balances.cash -= amt;
                } else if (t.type === 'DAMAGED_RECOVERY') {
                    if (provider === 'cash') balances.cash += amt;
                    else {
                        balances.online += amt;
                        if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) balances.roinet += amt;
                        else if (provider.includes('crgb') || provider.includes('cgb')) { balances.crgb += amt; }
                        else if (provider.includes('jio')) balances.jio += amt;
                    }
                } else if (t.type === 'CASH_WITHDRAWAL') {
                    balances.online -= amt;
                    balances.cash += amt;
                } else if (t.type === 'CASH_DEPOSIT') {
                    balances.cash -= amt;
                    balances.online += amt;
                } else if (t.type === 'OTHER_INCOME') {
                    if (provider === 'cash') balances.cash += amt;
                    else balances.online += amt;
                } else if (t.type === 'SETTLEMENT') {
                    balances.online += amt;
                    if (t.chargesType === 'Online') balances.online -= chg;
                    else balances.cash -= chg;
                    const totalDeduction = amt + chg;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet -= totalDeduction;
                    } else if (provider.includes('crgb')) {
                        balances.crgb -= totalDeduction;
                    } else if (provider.includes('jio')) {
                        balances.jio -= totalDeduction;
                    } else {
                        balances.online -= totalDeduction;
                    }
                } else if (t.type === 'ONLINE_WORK') {
                    balances.online -= amt;
                    if (provider === 'cash') balances.cash += amt;
                    else balances.online += amt;
                } else if (t.type === 'ADD_CAPITAL') {
                    if (provider === 'cash') balances.cash += amt;
                    else balances.online += amt;
                } else if (t.type === 'SHARE_WITHDRAWN') {
                    if (provider === 'cash') balances.cash -= amt;
                    else balances.online -= amt;
                } else if (t.type === 'PENDING_ADD') {
                    balances.pending += amt;
                    if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) balances.cash -= amt;
                    else balances.online -= amt;
                } else if (t.type === 'PENDING_REMOVE') {
                    balances.pending -= amt;
                    if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) balances.cash += amt;
                    else balances.online += amt;
                } else if (t.type === 'EMI_COLLECTION' || t.type === 'INTEREST_INCOME' || t.type === 'PROCESSING_FEE') {
                    if (t.type === 'EMI_COLLECTION') balances.pendingFinance -= amt;
                    if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) balances.cash += amt;
                    else balances.online += amt;
                } else if (t.type === 'EMI_REVERSAL' || t.type === 'EMI_DISBURSEMENT') {
                    balances.pendingFinance += amt;
                    if (provider === 'cash' || (t.depositBy && t.depositBy.toLowerCase() === 'cash')) balances.cash -= amt;
                    else balances.online -= amt;
                }
            });

            totalManualCash += manualCash;
            totalSysCash += balances.cash;
            totalManualOnline += manualOnline;
            totalSysOnline += (balances.online + balances.roinet + balances.crgb + balances.jio + balances.pending + balances.pendingFinance);
        });

        const finalCashDiff = totalManualCash - totalSysCash;
        const finalOnlineDiff = totalManualOnline - totalSysOnline;
        const finalIncomeDiff = totalManualIncome - totalSysIncome;

        // Populate Summary Cards
        const updateCard = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = val; };
        updateCard('recon-manual-cash-card', `₹${Math.round(totalManualCash / divisor).toLocaleString('en-IN')}`);
        updateCard('recon-system-cash-card', `₹${Math.round(totalSysCash / divisor).toLocaleString('en-IN')}`);
        updateCard('recon-cash-diff-card', `${finalCashDiff > 0 ? '+' : ''}${Math.round(finalCashDiff / divisor).toLocaleString('en-IN')}`);

        updateCard('recon-manual-online-card', `₹${Math.round(totalManualOnline / divisor).toLocaleString('en-IN')}`);
        updateCard('recon-system-online-card', `₹${Math.round(totalSysOnline / divisor).toLocaleString('en-IN')}`);
        updateCard('recon-online-diff-card', `${finalOnlineDiff > 0 ? '+' : ''}${Math.round(finalOnlineDiff / divisor).toLocaleString('en-IN')}`);

        updateCard('recon-manual-income-card', `₹${Math.round(totalManualIncome / divisor).toLocaleString('en-IN')}`);
        updateCard('recon-system-income-card', `₹${Math.round(totalSysIncome / divisor).toLocaleString('en-IN')}`);
        updateCard('recon-income-diff-card', `${finalIncomeDiff > 0 ? '+' : ''}${Math.round(finalIncomeDiff / divisor).toLocaleString('en-IN')}`);
        } finally {
            if (renderSeq === _reportRenderSeq) {
                setReportsCenterLoading(false);
            }
        }
    }

    function modeToTitle(mode) {
        if (mode === 'date') return 'Daily';
        if (mode === 'month') return monthSelect?.value;
        if (mode === 'year') return yearSelect?.value;
        return 'Overall';
    }

    // Reactive Events
    [dateInput, monthSelect, yearSelect].forEach(el => {
        if (el) el.oninput = () => {
            updateNavLabel();
            renderReport();
        };
    });
    if (searchInput) {
        searchInput.oninput = () => renderReport({ showLoader: false });
    }
    if (btnApply) btnApply.onclick = () => renderReport();

    document.addEventListener('privacyModeChanged', () => {
        renderReport({ showLoader: false });
    });

    try {
        // Step 1: Try instant render from lightweight IndexedDB cache (no 24k+ dailyTxns blob)
        const idbCached = await _reportsIdbGet('reports_snapshot_v2');
        const hasInstantCache = Boolean(idbCached && idbCached.entries && idbCached.entries.length > 0);
        if (hasInstantCache) {
            cachedEntries = idbCached.entries;
            cachedWithdrawals = idbCached.withdrawals || [];
            cachedAccounts = idbCached.accounts || [];
            console.log(`[Reports Perf] Instant cache hit: ${cachedEntries.length} entries`);
            await populateFilters();
            updateUI();
            await renderReport({ showLoader: true });
        } else {
            updateUI();
            setReportsCenterLoading(true, 'Loading Analytics', 'Fetching entries & scoped metrics...');
        }

        // Step 2: Fetch entries, withdrawals, accounts, plus ONLY current scope dailyTxns (~50 docs for daily mode!)
        const freshEntriesP = (window._entriesCache && window._entriesCache.length > 0)
            ? Promise.resolve([...window._entriesCache])
            : (window._entriesFirstLoadPromise || getEntries(true));
        const freshWithdrawalsP = getWithdrawals(true);
        const freshAccountsP = getAccounts(true);

        const [e, w, a] = await Promise.all([freshEntriesP, freshWithdrawalsP, freshAccountsP]);
        cachedEntries = (e && e.length > 0) ? e : await getEntries(true);
        cachedWithdrawals = w;
        cachedAccounts = a;

        await populateFilters();
        await getDailyTxnsForScope(currentMode, true).catch(() => []);
        await renderReport({ showLoader: !hasInstantCache });

        _reportsIdbSet('reports_snapshot_v2', {
            entries: cachedEntries,
            withdrawals: cachedWithdrawals,
            accounts: cachedAccounts,
            updatedAt: Date.now()
        }).catch(() => {});
        console.log(`[Reports Perf] Live scoped sync complete (${currentMode}).`);
    } catch (err) {
        console.error('[Reports Init Error]', err);
        setReportsCenterLoading(false);
    }
}

// --- Logic for Bank Withdrawals ---
async function initBankWithdrawals() {
    console.log("[DEBUG] initBankWithdrawals starting for redesigned analytics dashboard...");
    const tableBody = document.getElementById('bank-data-body');
    if (!tableBody) {
        console.log("[DEBUG] tableBody not found, exiting initBankWithdrawals.");
        return;
    }

    const accountForm = document.getElementById('account-form');
    const withdrawalForm = document.getElementById('withdrawal-form');
    const accountViewHeader = document.getElementById('account-view-header');
    const addWithdrawalSection = document.getElementById('add-withdrawal-section');
    const backBtn = document.getElementById('back-to-accounts');
    const addAccountBtn = document.getElementById('add-job-account-btn');
    const accountsHeader = document.getElementById('accounts-header');
    const withdrawalsHeader = document.getElementById('withdrawals-header');

    // Stats
    const fyTotalDisplay = document.getElementById('fy-total-display');
    const fyPercentage = document.getElementById('fy-percentage');
    const fyProgressBar = document.getElementById('fy-progress-bar');
    const fyDatesDisplay = document.getElementById('fy-dates-display');

    let currentView = 'accounts'; // accounts or withdrawals
    let activeAccountId = null;
    let deleteTargetId = null;
    let deleteTargetType = null; // 'account' or 'withdrawal'

    window.currentTimeFilter = window.currentTimeFilter || 'ALL';

    // Account Modal Elements
    const accountModal = document.getElementById('account-modal');
    const modalTitle = document.getElementById('account-modal-title');

    function openAccountModal(id = null) {
        if (accountModal) {
            accountModal.classList.remove('hidden');
            if (id) {
                if (modalTitle) modalTitle.innerText = "Edit Account";
            } else {
                if (modalTitle) modalTitle.innerText = "Add Account";
                if (accountForm) accountForm.reset();
                const editIdEl = document.getElementById('edit-account-id');
                if (editIdEl) editIdEl.value = '';
            }
        }
    }
    window.openAccountModal = openAccountModal;

    function closeAccountModal() {
        if (accountModal) accountModal.classList.add('hidden');
    }
    window.closeAccountModal = closeAccountModal;

    // Delete Modal Elements
    const deleteModal = document.getElementById('delete-confirm-modal');
    const confirmDeleteBtn = document.getElementById('confirm-delete-btn');
    const cancelDeleteBtn = document.getElementById('cancel-delete-btn');

    function getCurrentFYDates() {
        const today = new Date();
        const year = today.getFullYear();
        let startYear, endYear;

        if (today.getMonth() >= 3) { // April to Dec
            startYear = year;
            endYear = year + 1;
        } else { // Jan to March
            startYear = year - 1;
            endYear = year;
        }

        const start = new Date(startYear, 3, 1);
        const end = new Date(endYear, 2, 31, 23, 59, 59);
        return { start, end, label: `FY ${startYear}-${endYear}` };
    }

    const formatCurrency = (amount) => {
        return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(amount);
    };

    function updateAnalyticsPanel(withdrawalsList, totalLimit, currentFYTotal) {
        const now = new Date();
        const currentMonth = now.getMonth();
        const currentYear = now.getFullYear();

        // 1. Remaining Limit
        const remaining = Math.max(0, totalLimit - currentFYTotal);
        const remDisplay = document.getElementById('remaining-limit-display');
        if (remDisplay) remDisplay.innerText = formatCurrency(remaining);

        // 2. This Month's Withdrawals
        const monthlyTotal = withdrawalsList.reduce((sum, w) => {
            const d = new Date(w.date);
            if (d.getMonth() === currentMonth && d.getFullYear() === currentYear) {
                return sum + (parseFloat(w.amount) || 0);
            }
            return sum;
        }, 0);
        const monthDisplay = document.getElementById('monthly-total-display');
        if (monthDisplay) monthDisplay.innerText = formatCurrency(monthlyTotal);

        // 3. Last Withdrawal
        let latestW = null;
        let latestTime = 0;
        withdrawalsList.forEach(w => {
            const t = new Date(w.date).getTime();
            if (t > latestTime) {
                latestTime = t;
                latestW = w;
            }
        });
        const lastAmountEl = document.getElementById('last-withdrawal-amount');
        const lastDateEl = document.getElementById('last-withdrawal-date');
        if (latestW) {
            if (lastAmountEl) lastAmountEl.innerText = formatCurrency(parseFloat(latestW.amount) || 0);
            if (lastDateEl) lastDateEl.innerText = new Date(latestW.date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) + (latestW.method ? ` • ${latestW.method}` : '');
        } else {
            if (lastAmountEl) lastAmountEl.innerText = "-";
            if (lastDateEl) lastDateEl.innerText = "No entries found";
        }

        // 4. Most Used Method & Distribution
        const methodCounts = {};
        const methodAmounts = {};
        let totalAmountAll = 0;

        withdrawalsList.forEach(w => {
            const m = w.method || 'Other';
            const amt = parseFloat(w.amount) || 0;
            methodCounts[m] = (methodCounts[m] || 0) + 1;
            methodAmounts[m] = (methodAmounts[m] || 0) + amt;
            totalAmountAll += amt;
        });

        let topMethod = "-";
        let maxCount = 0;
        Object.entries(methodCounts).forEach(([m, count]) => {
            if (count > maxCount) {
                maxCount = count;
                topMethod = m;
            }
        });
        const mostUsedEl = document.getElementById('most-used-method-display');
        if (mostUsedEl) mostUsedEl.innerText = topMethod === '-' ? '-' : `${topMethod} (${maxCount} times)`;

        // Distribution Bars
        const breakdownContainer = document.getElementById('method-breakdown-container');
        if (breakdownContainer) {
            if (Object.keys(methodAmounts).length === 0) {
                breakdownContainer.innerHTML = `<p class="text-purple-200/50 text-center py-2 text-[11px]">No method data available</p>`;
            } else {
                const colors = {
                    'ATM': 'from-blue-400 to-blue-600',
                    'ATM QR Code': 'from-indigo-400 to-indigo-600',
                    'ATM Inside Branch': 'from-amber-400 to-amber-600',
                    'Cheque': 'from-purple-400 to-purple-600',
                    'Yono': 'from-pink-400 to-pink-600',
                    'Other': 'from-emerald-400 to-emerald-600'
                };
                
                let html = '';
                Object.entries(methodAmounts).sort((a,b) => b[1] - a[1]).forEach(([m, amt]) => {
                    const pct = totalAmountAll > 0 ? (amt / totalAmountAll) * 100 : 0;
                    let color = colors['Other'];
                    if (m === 'ATM') color = colors['ATM'];
                    else if (m === 'ATM QR Code') color = colors['ATM QR Code'];
                    else if (m === 'ATM Inside Branch') color = colors['ATM Inside Branch'];
                    else if (m.includes('Cheque')) color = colors['Cheque'];
                    else if (m.includes('Yono')) color = colors['Yono'];

                    html += `
                        <div class="space-y-1 group/bar">
                            <div class="flex justify-between text-[11px] font-extrabold tracking-wider">
                                <span class="text-purple-100 group-hover/bar:text-white transition-colors">${m}</span>
                                <span class="text-purple-200 font-mono">${formatCurrency(amt)} (${pct.toFixed(0)}%)</span>
                            </div>
                            <div class="h-2 w-full bg-white/10 rounded-full overflow-hidden p-0.5 border border-white/5">
                                <div class="h-full bg-gradient-to-r ${color} rounded-full transition-all duration-1000 shadow-sm" style="width: ${pct}%"></div>
                            </div>
                        </div>
                    `;
                });
                breakdownContainer.innerHTML = html;
            }
        }
    }

    async function renderView() {
        console.log("[DEBUG] renderView starting, currentView:", currentView);
        try {
            const accounts = await loadBankAccounts();
            const withdrawalsList = await loadBankWithdrawals();
            console.log(`[DEBUG] Loaded ${accounts.length} accounts and ${withdrawalsList.length} withdrawals.`);

            tableBody.innerHTML = '';

            const fy = getCurrentFYDates();
            if (fyDatesDisplay) fyDatesDisplay.innerText = fy.label;

            const limitDisplay = document.getElementById('limit-display');

            if (currentView === 'accounts') {
                let grandFyTotal = 0;
                withdrawalsList.forEach(w => {
                    const wDate = new Date(w.date);
                    if (wDate >= fy.start && wDate <= fy.end) {
                        grandFyTotal += (parseFloat(w.amount) || 0);
                    }
                });

                const totalAccounts = Math.max(1, accounts.length);
                const grandLimit = totalAccounts * 10000000;
                const grandPercent = (grandFyTotal / grandLimit) * 100;

                if (fyTotalDisplay) {
                    fyTotalDisplay.innerText = formatCurrency(grandFyTotal);
                    const prevEl = fyTotalDisplay.previousElementSibling;
                    if (prevEl && prevEl.querySelector('#fy-label-title')) {
                        prevEl.querySelector('#fy-label-title').innerText = "TOTAL YEAR WITHDRAWALS (ALL ACCOUNTS)";
                    }
                }
                if (fyPercentage) {
                    fyPercentage.innerText = `${grandPercent.toFixed(1)}% Used`;
                    fyPercentage.className = `px-2.5 py-1 rounded-lg text-[11px] font-black border ${grandPercent >= 100 ? 'bg-rose-500/20 text-rose-300 border-rose-500/30' : (grandPercent >= 80 ? 'bg-orange-500/20 text-orange-300 border-orange-500/30' : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30')}`;
                }
                if (fyProgressBar) {
                    fyProgressBar.style.width = `${Math.min(grandPercent, 100)}%`;
                    fyProgressBar.className = `h-full rounded-full transition-all duration-1000 ${grandPercent >= 100 ? 'bg-gradient-to-r from-rose-400 to-rose-600 shadow-rose-500/50' : (grandPercent >= 80 ? 'bg-gradient-to-r from-orange-400 to-orange-600 shadow-orange-500/50' : 'bg-gradient-to-r from-emerald-400 to-emerald-500 shadow-emerald-500/50')}`;
                }
                if (limitDisplay) limitDisplay.innerText = `Combined Limit: ${formatCurrency(grandLimit)} (Sec 194N)`;

                updateAnalyticsPanel(withdrawalsList, grandLimit, grandFyTotal);

                const tableTitle = document.getElementById('table-title-label');
                const tableSub = document.getElementById('table-subtitle-label');
                if (tableTitle) tableTitle.innerText = "Bank Accounts Overview";
                if (tableSub) tableSub.innerText = "Select an account below to explore its detailed cash withdrawal history";

                if (backBtn) backBtn.classList.add('hidden');
                if (addAccountBtn) addAccountBtn.classList.remove('hidden');
                if (addWithdrawalSection) addWithdrawalSection.classList.add('hidden');
                if (accountsHeader) accountsHeader.classList.remove('hidden');
                if (withdrawalsHeader) withdrawalsHeader.classList.add('hidden');

                let filteredAccounts = accounts;
                const searchInput = document.getElementById('search-filter');
                if (searchInput && searchInput.value) {
                    const q = searchInput.value.toLowerCase().trim();
                    filteredAccounts = filteredAccounts.filter(acc => (acc.name || '').toLowerCase().includes(q));
                }

                if (filteredAccounts.length === 0) {
                    tableBody.innerHTML = `<tr><td colspan="7" class="px-6 py-12 text-center text-slate-400 font-bold">No matching bank accounts found.</td></tr>`;
                } else {
                    filteredAccounts.forEach((acc, index) => {
                        const accWithdrawals = withdrawalsList.filter(w => String(w.accountId) === String(acc.id));
                        let fyTotal = 0;
                        accWithdrawals.forEach(w => {
                            const wDate = new Date(w.date);
                            if (wDate >= fy.start && wDate <= fy.end) {
                                fyTotal += (parseFloat(w.amount) || 0);
                            }
                        });

                        const limit = 10000000;
                        const pecent = (fyTotal / limit) * 100;
                        const statusClass = pecent >= 100 ? 'bg-rose-100 dark:bg-rose-900/30 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-800' : (pecent >= 80 ? 'bg-orange-100 dark:bg-orange-900/30 text-orange-600 dark:text-orange-400 border-orange-200 dark:border-orange-800' : 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800');
                        const statusText = pecent >= 100 ? 'OVER LIMIT' : (pecent >= 80 ? 'WARNING' : 'SAFE');

                        let holder = acc.name;
                        let bank = "-";
                        let accNo = "-";
                        let type = "-";

                        if (acc.name.includes('|')) {
                            const parts = acc.name.split('|');
                            holder = parts[0] || "-";
                            bank = parts[1] || "-";
                            accNo = parts[2] || "-";
                            type = parts[3] || "-";
                        } else {
                            const nameParts = acc.name.toUpperCase().split(/\s+/);
                            const banks = ["SBI", "HDFC", "ICICI", "AXIS", "PNB", "BOB", "CANARA", "UNION", "IDFC", "KOTAK", "CRGB"];
                            const types = ["CURRENT", "SAVING", "FD", "RD", "LOAN", "CC"];

                            let foundBankIdx = -1;
                            let foundTypeIdx = -1;

                            nameParts.forEach((part, i) => {
                                if (banks.includes(part)) foundBankIdx = i;
                                if (types.includes(part)) foundTypeIdx = i;
                            });

                            if (foundBankIdx !== -1) {
                                bank = nameParts[foundBankIdx];
                                holder = nameParts.slice(0, foundBankIdx).join(" ");
                            }
                            if (foundTypeIdx !== -1) {
                                type = nameParts[foundTypeIdx];
                                if (foundBankIdx === -1) {
                                    holder = nameParts.slice(0, foundTypeIdx).join(" ");
                                } else if (foundTypeIdx > foundBankIdx) {
                                    const middle = nameParts.slice(foundBankIdx + 1, foundTypeIdx).join(" ");
                                    if (middle && !middle.includes("A/C")) accNo = middle;
                                }
                            }
                            const acMatch = acc.name.match(/A\/c\s*(\d+)/i) || acc.name.match(/(\d{4,})/);
                            if (acMatch) {
                                accNo = acMatch[1];
                                holder = holder.replace(acMatch[0], "").trim();
                            }
                            if (!holder) holder = acc.name;
                        }

                        const tr = document.createElement('tr');
                        tr.className = "hover:bg-primary/5 dark:hover:bg-primary/10 transition-all cursor-pointer group border-b border-slate-100 dark:border-slate-800/60 animate-in fade-in slide-in-from-left-2 duration-300 font-semibold";
                        tr.style.animationDelay = `${index * 30}ms`;
                        tr.onclick = () => { showAccountDetails(acc.id); };
                        tr.innerHTML = `
                            <td class="px-5 py-4 align-middle text-center text-sm font-bold text-slate-400 w-14">${index + 1}</td>
                            <td class="px-5 py-4 align-middle whitespace-nowrap">
                                <div class="flex flex-col leading-tight">
                                    <span class="text-sm font-bold text-slate-800 dark:text-white group-hover:text-primary transition-colors">${holder}</span>
                                    
                                </div>
                            </td>
                            <td class="px-5 py-4 align-middle text-center whitespace-nowrap"><span class="text-sm font-bold text-slate-600 dark:text-slate-300">${bank}</span></td>
                            <td class="px-5 py-4 align-middle text-center whitespace-nowrap"><span class="text-sm font-mono font-bold text-slate-700 dark:text-slate-200">${accNo}</span></td>
                            <td class="px-5 py-4 align-middle text-center whitespace-nowrap"><span class="text-[10px] font-bold px-2 py-1 bg-primary/10 text-primary dark:text-purple-300 rounded border border-primary/20 tracking-wider uppercase">${type}</span></td>
                            <td class="px-5 py-4 align-middle text-right whitespace-nowrap"><span class="text-sm font-bold text-rose-600 dark:text-rose-400">${formatCurrency(fyTotal)}</span></td>
                            <td class="px-5 py-4 align-middle text-center whitespace-nowrap"><span class="px-3 py-1 rounded-full text-xs font-bold border ${statusClass}">${statusText} (${pecent.toFixed(1)}%)</span></td>
                        `;
                        tableBody.appendChild(tr);
                    });
                }
            } else {
                const acc = accounts.find(a => String(a.id) === String(activeAccountId));
                if (!acc) { showAccountsList(); return; }

                let holder = acc.name;
                let bank = "Bank";
                let accNo = "";
                if (acc.name.includes('|')) {
                    const parts = acc.name.split('|');
                    holder = parts[0];
                    bank = parts[1] || "Bank";
                    accNo = parts[2] ? ` • A/c ${parts[2]}` : "";
                }

                const tableTitle = document.getElementById('table-title-label');
                const tableSub = document.getElementById('table-subtitle-label');
                if (tableTitle) tableTitle.innerText = `Account: ${holder}`;
                if (tableSub) tableSub.innerText = `Showing withdrawal history and limits for ${bank}${accNo}`;

                if (backBtn) backBtn.classList.remove('hidden');
                if (addAccountBtn) addAccountBtn.classList.add('hidden');
                if (addWithdrawalSection) addWithdrawalSection.classList.remove('hidden');
                if (accountsHeader) accountsHeader.classList.add('hidden');
                if (withdrawalsHeader) withdrawalsHeader.classList.remove('hidden');

                const accWithdrawals = withdrawalsList.filter(w => String(w.accountId) === String(activeAccountId));
                accWithdrawals.sort((a, b) => {
                    const d1 = new Date(a.date);
                    const d2 = new Date(b.date);
                    if (d1.getTime() !== d2.getTime()) return d2 - d1;
                    return (b.id || 0) - (a.id || 0);
                });

                let fyTotal = 0;
                accWithdrawals.forEach(w => {
                    const amount = parseFloat(w.amount) || 0;
                    const wDate = new Date(w.date);
                    if (wDate >= fy.start && wDate <= fy.end) {
                        fyTotal += amount;
                    }
                });

                const limit = 10000000;
                const pecent = (fyTotal / limit) * 100;
                if (fyTotalDisplay) {
                    fyTotalDisplay.innerText = formatCurrency(fyTotal);
                    const prevEl = fyTotalDisplay.previousElementSibling;
                    if (prevEl && prevEl.querySelector('#fy-label-title')) {
                        prevEl.querySelector('#fy-label-title').innerText = `TOTAL FY WITHDRAWALS (${holder.toUpperCase()})`;
                    }
                }
                if (fyPercentage) {
                    fyPercentage.innerText = `${pecent.toFixed(1)}% Used`;
                    fyPercentage.className = `px-2.5 py-1 rounded-lg text-[11px] font-black border ${pecent >= 100 ? 'bg-rose-500/20 text-rose-300 border-rose-500/30' : (pecent >= 80 ? 'bg-orange-500/20 text-orange-300 border-orange-500/30' : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30')}`;
                }
                if (fyProgressBar) {
                    fyProgressBar.style.width = `${Math.min(pecent, 100)}%`;
                    fyProgressBar.className = `h-full rounded-full transition-all duration-1000 ${pecent >= 100 ? 'bg-gradient-to-r from-rose-400 to-rose-600 shadow-rose-500/50' : (pecent >= 80 ? 'bg-gradient-to-r from-orange-400 to-orange-600 shadow-orange-500/50' : 'bg-gradient-to-r from-emerald-400 to-emerald-500 shadow-emerald-500/50')}`;
                }
                if (limitDisplay) limitDisplay.innerText = `Limit: ₹1.00 Cr (Sec 194N)`;

                updateAnalyticsPanel(accWithdrawals, limit, fyTotal);

                // Apply Filters
                let filteredWithdrawals = accWithdrawals;

                const now = new Date();
                if (window.currentTimeFilter === 'TODAY') {
                    const todayStr = now.toISOString().split('T')[0];
                    filteredWithdrawals = filteredWithdrawals.filter(w => w.date === todayStr);
                } else if (window.currentTimeFilter === 'MONTH') {
                    const curMonth = now.getMonth();
                    const curYear = now.getFullYear();
                    filteredWithdrawals = filteredWithdrawals.filter(w => {
                        const d = new Date(w.date);
                        return d.getMonth() === curMonth && d.getFullYear() === curYear;
                    });
                } else if (window.currentTimeFilter === 'FY') {
                    filteredWithdrawals = filteredWithdrawals.filter(w => {
                        const d = new Date(w.date);
                        return d >= fy.start && d <= fy.end;
                    });
                }

                const methodSel = document.getElementById('method-filter');
                if (methodSel && methodSel.value && methodSel.value !== 'ALL') {
                    const selMethod = methodSel.value;
                    if (selMethod === 'Cheque') {
                        filteredWithdrawals = filteredWithdrawals.filter(w => (w.method || '').includes('Cheque'));
                    } else if (selMethod === 'Yono') {
                        filteredWithdrawals = filteredWithdrawals.filter(w => (w.method || '').includes('Yono'));
                    } else {
                        filteredWithdrawals = filteredWithdrawals.filter(w => (w.method || '') === selMethod);
                    }
                }

                const searchInput = document.getElementById('search-filter');
                if (searchInput && searchInput.value) {
                    const q = searchInput.value.toLowerCase().trim();
                    filteredWithdrawals = filteredWithdrawals.filter(w => {
                        return (w.method || '').toLowerCase().includes(q) ||
                               (w.note || '').toLowerCase().includes(q) ||
                               String(w.amount || '').includes(q) ||
                               (w.date || '').includes(q);
                    });
                }

                if (filteredWithdrawals.length === 0) {
                    tableBody.innerHTML = `<tr><td colspan="5" class="px-6 py-12 text-center text-slate-400 font-bold">No matching withdrawal records found.</td></tr>`;
                } else {
                    filteredWithdrawals.forEach((w, index) => {
                        const amount = parseFloat(w.amount) || 0;
                        const wDate = new Date(w.date);

                        let methodHtml = `<span class="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-3 py-1 rounded-xl text-xs font-black border border-slate-200 dark:border-slate-700">${w.method}</span>`;
                        if (w.method === 'ATM') methodHtml = `<span class="bg-blue-500/10 text-blue-600 dark:text-blue-400 px-3 py-1 rounded-xl text-xs font-black border border-blue-500/20 shadow-sm">ATM</span>`;
                        if (w.method === 'ATM QR Code') methodHtml = `<span class="bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 px-3 py-1 rounded-xl text-xs font-black border border-indigo-500/20 shadow-sm">ATM QR</span>`;
                        if (w.method === 'ATM Inside Branch') methodHtml = `<span class="bg-amber-500/10 text-amber-600 dark:text-amber-400 px-3 py-1 rounded-xl text-xs font-black border border-amber-500/20 shadow-sm">In-Branch ATM</span>`;
                        if (w.method.includes('Cheque')) methodHtml = `<span class="bg-purple-500/10 text-purple-600 dark:text-purple-400 px-3 py-1 rounded-xl text-xs font-black border border-purple-500/20 shadow-sm">Cheque</span>`;
                        if (w.method.includes('Yono')) methodHtml = `<span class="bg-pink-500/10 text-pink-600 dark:text-pink-400 px-3 py-1 rounded-xl text-xs font-black border border-pink-500/20 shadow-sm">Yono Cash</span>`;

                        let autoBadge = w.dailyTxnId ? `<span class="ml-2 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 px-2.5 py-0.5 rounded-lg text-[10px] font-black uppercase tracking-wider inline-flex items-center gap-1 border border-emerald-500/30 align-middle"><span class="material-symbols-outlined text-[12px]">auto_awesome</span> Auto Entry</span>` : '';

                        const tr = document.createElement('tr');
                        tr.className = "hover:bg-primary/5 dark:hover:bg-primary/10 transition-all group border-b border-slate-100 dark:border-slate-800/60 animate-in fade-in slide-in-from-right-2 duration-300 font-semibold";
                        tr.style.animationDelay = `${index * 30}ms`;
                        tr.innerHTML = `
                            <td class="px-5 py-4 align-middle text-center text-sm font-bold text-slate-400 w-14">${index + 1}</td>
                            <td class="px-5 py-4 align-middle whitespace-nowrap"><span class="text-sm font-bold text-slate-800 dark:text-slate-200">${wDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</span></td>
                            <td class="px-5 py-4 align-middle text-right whitespace-nowrap"><span class="text-sm font-bold text-rose-600 dark:text-rose-400">${formatCurrency(amount)}</span></td>
                            <td class="px-5 py-4 align-middle text-center whitespace-nowrap">${methodHtml}</td>
                            <td class="px-5 py-4 align-middle whitespace-nowrap">
                                <div class="flex items-center gap-1.5 whitespace-nowrap">
                                    <span class="text-sm text-slate-700 dark:text-slate-300 font-semibold whitespace-nowrap">${w.note || "-"}</span>
                                    ${autoBadge}
                                </div>
                            </td>
                        `;
                        tableBody.appendChild(tr);
                    });
                }
            }
        } catch (e) { console.error("render error:", e); }
    }

    if (accountForm) {
        accountForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const holder = document.getElementById('modal-acc-holder').value.trim();
            const bank = document.getElementById('modal-acc-bank').value.trim();
            const number = document.getElementById('modal-acc-number').value.trim();
            const type = document.getElementById('modal-acc-type').value.trim();
            const branch = document.getElementById('modal-acc-branch').value.trim();

            const editId = document.getElementById('edit-account-id').value;

            if (holder && bank && number) {
                const combinedName = `${holder}|${bank}|${number}|${type}|${branch}`;
                const uniqueId = editId || Date.now();
                await saveBankAccount({ id: uniqueId, name: combinedName });
                closeAccountModal();
                await renderView();
                if (window.populateBankAccountsDropdown) await populateBankAccountsDropdown();
            }
        });
    }

    async function showAccountDetails(id) {
        currentView = 'withdrawals';
        activeAccountId = id;
        await renderView();
    }
    window.showAccountDetails = showAccountDetails;

    async function showAccountsList() {
        currentView = 'accounts';
        activeAccountId = null;
        await renderView();
    }
    window.showAccountsList = showAccountsList;

    window.applyWithdrawalsFilter = async () => {
        await renderView();
    };

    window.setTimeFilter = async (tf) => {
        window.currentTimeFilter = tf;
        document.querySelectorAll('.time-chip').forEach(c => c.classList.remove('active'));
        if (event && event.target) {
            event.target.classList.add('active');
        }
        await renderView();
    };

    window.exportWithdrawalsCSV = async () => {
        const withdrawals = await loadBankWithdrawals();
        const accounts = await loadBankAccounts();
        
        let toExport = withdrawals;
        if (currentView === 'withdrawals' && activeAccountId) {
            toExport = withdrawals.filter(w => String(w.accountId) === String(activeAccountId));
        }
        
        if (toExport.length === 0) {
            alert("No withdrawal data available to export.");
            return;
        }
        
        let csv = "ID,Account,Date,Amount,Method,Note,AutoSynced\n";
        toExport.forEach(w => {
            const acc = accounts.find(a => String(a.id) === String(w.accountId));
            let accName = acc ? acc.name : "Unknown";
            if (accName.includes('|')) accName = accName.split('|')[0];
            csv += `"${w.id}","${accName}","${w.date}","${w.amount}","${w.method}","${(w.note || '').replace(/"/g, '""')}","${w.dailyTxnId ? 'YES' : 'NO'}"\n`;
        });
        
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.setAttribute("href", url);
        link.setAttribute("download", `Withdrawals_Export_${new Date().toISOString().split('T')[0]}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    await renderView();
}
window.showSecurityPIN = function (routeName, onSuccess, onCancel) {
    if (document.getElementById('pin-modal')) return;

    const accentColor = localStorage.getItem('biz_accent_color') || '#7f13ec';

    const modalHTML = `
    <div id="pin-modal" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.8);display:flex;align-items:center;justify-content:center;z-index:99999;backdrop-filter:blur(10px);">
        <style>
            @keyframes pin-spin {
                from { transform: rotate(0deg); }
                to { transform: rotate(360deg); }
            }
        </style>
        <div style="background:white;padding:32px;border-radius:24px;box-shadow:0 20px 50px rgba(0,0,0,0.3);text-align:center;width:90%;max-width:360px;border:1px solid ${accentColor}33;" class="dark:bg-slate-900 dark:border-primary/30">
            <div style="width:64px;height:64px;background:${accentColor}1a;border-radius:20px;display:flex;align-items:center;justify-content:center;margin:0 auto 20px;color:${accentColor};">
                <span class="material-symbols-outlined" style="font-size:32px;">lock</span>
            </div>
            <h3 style="margin-top:0;font-weight:900;color:#1e293b;font-size:22px;margin-bottom:8px;letter-spacing:-0.025em;" class="dark:text-white">Security Check</h3>
            <p style="color:#64748b;font-size:14px;margin-bottom:28px;font-weight:500;line-height:1.5;" class="dark:text-slate-400">Enter the 6-digit PIN to access <br/><span style="color:${accentColor};font-weight:bold;">${routeName}</span>.</p>
            
            <div style="display:flex;gap:8px;justify-content:center;margin-bottom:32px;" id="pin-container">
                ${[1, 2, 3, 4, 5, 6].map(() => `
                    <input type="password" class="pin-digit dark:bg-slate-800 dark:border-slate-700 dark:text-white focus:border-primary" style="width:42px;height:52px;font-size:24px;text-align:center;border:2px solid #e2e8f0;border-radius:12px;outline:none;transition:all 0.2s;" maxlength="1" inputmode="numeric">
                `).join('')}
            </div>

            <div style="display:flex;gap:12px;">
                <button id="pin-cancel" style="flex:1;padding:14px;border:none;background:#f1f5f9;color:#475569;border-radius:14px;font-weight:bold;cursor:pointer;transition:all 0.2s;" class="dark:bg-slate-800 dark:text-slate-300 hover:bg-slate-200">Cancel</button>
                <button id="pin-submit" style="flex:1;padding:14px;border:none;background:${accentColor};color:white;border-radius:14px;font-weight:bold;cursor:pointer;box-shadow:0 4px 12px ${accentColor}4d;transition:all 0.2s;" class="hover:scale-[1.02] active:scale-[0.98]">Unlock</button>
            </div>
        </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHTML);

    const inputs = document.querySelectorAll('.pin-digit');
    setTimeout(() => inputs[0].focus(), 100);

    const close = () => {
        const m = document.getElementById('pin-modal');
        if (m) m.remove();
    };

    document.getElementById('pin-cancel').addEventListener('click', () => {
        close();
        if (onCancel) onCancel();
    });

    const attemptUnlock = () => {
        const pin = Array.from(inputs).map(i => i.value).join('');
        if (pin.length < 6) return;

        if (pin === "202526") {
            const submitBtn = document.getElementById('pin-submit');
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.style.opacity = '0.7';
                submitBtn.style.cursor = 'not-allowed';
                submitBtn.innerHTML = `
                    <div style="display:flex;align-items:center;justify-content:center;gap:6px;">
                        <svg style="animation:pin-spin 1s linear infinite;width:16px;height:16px;color:white;" fill="none" viewBox="0 0 24 24">
                            <circle style="opacity:0.25;" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
                            <path style="opacity:0.75;" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                        </svg>
                        <span>Unlocking...</span>
                    </div>
                `;
            }
            setTimeout(() => {
                close();
                if (onSuccess) onSuccess();
            }, 300);
        } else {
            inputs.forEach(i => {
                i.style.borderColor = "#ef4444";
                i.style.background = "rgba(239, 68, 68, 0.05)";
                i.value = "";
            });
            inputs[0].focus();
            setTimeout(() => {
                inputs.forEach(i => {
                    i.style.borderColor = "";
                    i.style.background = "";
                });
            }, 1000);
        }
    };

    document.getElementById('pin-submit').addEventListener('click', attemptUnlock);

    inputs.forEach((input, index) => {
        input.addEventListener('input', () => {
            if (input.value && index < 5) inputs[index + 1].focus();
        });

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Backspace' && !input.value && index > 0) {
                inputs[index - 1].focus();
                inputs[index - 1].value = '';
            }
            if (e.key === 'Enter') attemptUnlock();
        });

        input.addEventListener('paste', (e) => {
            e.preventDefault();
            const pastedData = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '').slice(0, 6);
            for (let i = 0; i < pastedData.length; i++) {
                inputs[i].value = pastedData[i];
            }
            if (pastedData.length > 0) {
                inputs[Math.min(pastedData.length, 5)].focus();
            }
        });
    });
};

function protectPrivilegedLinks() {
    const selectors = [
        'a[href="add-entry-code.html"]',
        'a[data-page="add-entry-code.html"]',
        'a[href="settings-code.html"]',
        'a[data-page="settings-code.html"]',
        'a[href="daily-txn.html"]',
        'a[data-page="daily-txn.html"]'
    ].join(', ');

    document.querySelectorAll(selectors).forEach(link => {
        link.addEventListener('click', (e) => {
            const getSetting = window.getAppSetting || ((k, d) => d);
            const dtxnOpenInNewTab = getSetting('dtxn_openInNewTab', false);

            const targetHref = link.getAttribute('href') || link.getAttribute('data-page');
            let routeName = 'Add Entry';
            let pinEnabledKey = 'security_pin_enabled_add_entry';
            if (targetHref && targetHref.includes('settings')) {
                routeName = 'Settings';
                pinEnabledKey = 'security_pin_enabled_settings';
            } else if (targetHref && targetHref.includes('daily-txn')) {
                routeName = 'Daily Txn';
                pinEnabledKey = 'security_pin_enabled_daily_txn';
            }

            const pinEnabled = getSetting(pinEnabledKey, true);

            if (pinEnabled) {
                e.preventDefault();
                e.stopImmediatePropagation();
                window.showSecurityPIN(routeName, () => {
                    if (targetHref) {
                        if (routeName === 'Daily Txn' && dtxnOpenInNewTab) {
                            window.open(targetHref, '_blank');
                        } else {
                            window.location.href = targetHref;
                        }
                    }
                });
            } else {
                if (routeName === 'Daily Txn' && dtxnOpenInNewTab) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    window.open(targetHref, '_blank');
                }
            }
        });
    });
}

async function syncCreditFromDailyTxn(newTxn, dailyTxnId, isDelete = false) {
    try {
        if (isDelete) {
            let linkedCredit = null;
            try {
                const q = query(collection(db, "credits"), where("dailyTxnId", "==", String(dailyTxnId)));
                const qSnap = await getDocs(q);
                if (!qSnap.empty) {
                    linkedCredit = { ...qSnap.docs[0].data(), id: qSnap.docs[0].id };
                }
            } catch (_) {}
            if (!linkedCredit) {
                const existingCredits = await loadCredits();
                linkedCredit = existingCredits.find(cr => String(cr.dailyTxnId) === String(dailyTxnId));
            }
            if (linkedCredit) {
                await deleteCredit(linkedCredit.id);
                console.log('[CreditSync] Successfully deleted linked credit entry:', linkedCredit.id);
            }
            return;
        }

        const existingCredits = await loadCredits();
        let linkedCredit = existingCredits.find(cr => cr.dailyTxnId === dailyTxnId);

        if (!linkedCredit && newTxn && newTxn.note) {
            const targetName = newTxn.note.trim().toLowerCase();
            const customers = await loadCustomers();
            const customer = customers.find(c => c.name && c.name.trim().toLowerCase() === targetName);
            if (customer) {
                // Ensure we do not hijack an existing credit entry that is already linked to another daily transaction
                linkedCredit = existingCredits.find(cr => !cr.dailyTxnId && (cr.description === 'Synced from Daily Txn' || cr.note === newTxn.note.trim() || cr.note?.startsWith(newTxn.note.trim())) && cr.date === newTxn.date && String(cr.customerId) === String(customer.id));
            }
        }

        if (!newTxn || !['CREDIT_GIVEN', 'CREDIT_RECEIVED'].includes(newTxn.type)) {
            if (linkedCredit) {
                await deleteCredit(linkedCredit.id);
                console.log('[CreditSync] Deleted linked credit entry because txn type changed or cleared:', linkedCredit.id);
            }
            return;
        }

        const customers = await loadCustomers();
        const targetName = newTxn.note.trim().toLowerCase();
        let customer = customers.find(c => c.name && c.name.trim().toLowerCase() === targetName);

        if (!customer) {
            const newCust = {
                id: Date.now().toString(),
                name: newTxn.note.trim(),
                phone: '',
                address: newTxn.address || '',
                date: newTxn.date
            };
            await saveCustomer(newCust);
            customer = newCust;
        }

        const amountVal = newTxn.type === 'CREDIT_GIVEN' ? Number(newTxn.amount || 0) : 0;
        const paidVal = newTxn.type === 'CREDIT_RECEIVED' ? Number(newTxn.amount || 0) : 0;
        const remarkStr = newTxn.remark ? newTxn.remark.trim() : '';
        const noteStr = remarkStr ? remarkStr : (newTxn.address ? `(${newTxn.address})` : 'Synced from Daily Txn');

        if (linkedCredit) {
            linkedCredit.amount = amountVal;
            linkedCredit.paid = paidVal;
            linkedCredit.date = newTxn.date;
            linkedCredit.note = noteStr;
            linkedCredit.type = newTxn.type === 'CREDIT_GIVEN' ? 'given' : 'received';
            await saveCredit(linkedCredit);
            console.log('[CreditSync] Successfully updated credit entry for:', customer.name);
        } else {
            const creditEntry = {
                id: (Date.now() + 1).toString(),
                dailyTxnId: dailyTxnId,
                customerId: customer.id,
                amount: amountVal,
                paid: paidVal,
                date: newTxn.date,
                note: noteStr,
                description: `Synced from Daily Txn`,
                type: newTxn.type === 'CREDIT_GIVEN' ? 'given' : 'received'
            };
            await saveCredit(creditEntry);
            console.log('[CreditSync] Successfully created credit entry for:', customer.name);
        }
    } catch (err) {
        console.error('[CreditSync] Error syncing credit:', err);
    }
}

async function syncDepositCustomerFromDailyTxn(newTxn) {
    if (!newTxn || !['CUST_MONEY_IN', 'CUST_MONEY_OUT'].includes(newTxn.type)) return;
    try {
        const targetName = (newTxn.note || '').trim().toLowerCase();
        if (!targetName) return;
        
        const depositCustomers = await loadCustomers("deposit_customers");
        const existing = depositCustomers.find(c => c.name && c.name.trim().toLowerCase() === targetName);
        
        if (!existing) {
            console.log(`[DepositSync] Auto-creating new deposit customer: ${newTxn.note.trim()}`);
            const newCust = {
                id: Date.now().toString(),
                name: newTxn.note.trim(),
                phone: '',
                address: newTxn.address || '',
                date: newTxn.date || new Date().toISOString().split('T')[0]
            };
            await saveCustomer(newCust, "deposit_customers");
        }
    } catch(err) {
        console.error('[DepositSync] Failed to auto-create customer:', err);
    }
}

async function syncBankWithdrawalFromDailyTxn(newTxn, dailyTxnId, isDelete = false) {
    try {
        if (isDelete) {
            let linkedWithdrawal = null;
            try {
                const q = query(collection(db, "bank_withdrawals"), where("dailyTxnId", "==", String(dailyTxnId)));
                const qSnap = await getDocs(q);
                if (!qSnap.empty) {
                    const docSnap = qSnap.docs[0];
                    linkedWithdrawal = { ...docSnap.data(), id: docSnap.data().id || docSnap.id, firebaseId: docSnap.id };
                }
            } catch (_) {}
            if (!linkedWithdrawal) {
                const existingWithdrawals = await loadBankWithdrawals();
                linkedWithdrawal = existingWithdrawals.find(w => String(w.dailyTxnId) === String(dailyTxnId));
            }
            if (linkedWithdrawal) {
                await deleteBankWithdrawal(linkedWithdrawal.id || linkedWithdrawal.firebaseId);
                console.log('[BankWithdrawalSync] Successfully deleted linked withdrawal entry:', linkedWithdrawal.id);
            }
            return;
        }

        const existingWithdrawals = await loadBankWithdrawals();
        let linkedWithdrawal = existingWithdrawals.find(w => String(w.dailyTxnId) === String(dailyTxnId));

        if (!newTxn || newTxn.type !== 'CASH_WITHDRAWAL') {
            if (linkedWithdrawal) {
                await deleteBankWithdrawal(linkedWithdrawal.id || linkedWithdrawal.firebaseId);
                console.log('[BankWithdrawalSync] Deleted linked withdrawal entry because txn type changed or cleared:', linkedWithdrawal.id);
            }
            return;
        }

        let accountId = newTxn.accountId;
        if (!accountId && newTxn.bankName) {
            const accounts = await loadBankAccounts();
            const matched = accounts.find(a => a.name === newTxn.bankName);
            if (matched) accountId = matched.id;
        }

        if (!accountId) {
            console.warn('[BankWithdrawalSync] No accountId found for Cash Withdrawal transaction. Skipping sync.');
            return;
        }

        const amountVal = Number(newTxn.amount || 0);
        const remarkStr = newTxn.remark ? newTxn.remark.trim() : '';
        const noteStr = remarkStr ? remarkStr : (newTxn.note ? newTxn.note.trim() : 'Generated from Daily Transactions');

        if (linkedWithdrawal) {
            linkedWithdrawal.accountId = accountId;
            linkedWithdrawal.amount = amountVal;
            linkedWithdrawal.date = newTxn.date;
            linkedWithdrawal.note = noteStr;
            linkedWithdrawal.method = newTxn.method || linkedWithdrawal.method || "ATM";
            await saveBankWithdrawal(linkedWithdrawal);
            console.log('[BankWithdrawalSync] Successfully updated linked withdrawal entry:', linkedWithdrawal.id);
        } else {
            const newW = {
                id: Date.now().toString() + Math.floor(Math.random() * 1000),
                accountId: accountId,
                date: newTxn.date,
                amount: amountVal,
                method: newTxn.method || "ATM",
                note: noteStr,
                dailyTxnId: dailyTxnId,
                autoCreated: true
            };
            await saveBankWithdrawal(newW);
            console.log('[BankWithdrawalSync] Successfully created new linked withdrawal entry ID:', newW.id);
        }
    } catch (err) {
        console.error('[BankWithdrawalSync] Error during sync:', err);
    }
}

async function syncAccountFromDailyTxn(newTxn, dailyTxnId, isDelete = false) {
    try {
        if (!dailyTxnId) return;
        let linkedAccount = null;
        try {
            const q = query(collection(db, "accounts"), where("dailyTxnId", "==", String(dailyTxnId)));
            const qSnap = await getDocs(q);
            if (!qSnap.empty) {
                linkedAccount = qSnap.docs[0];
            }
        } catch (_) {
            const snap = await getDocs(collection(db, "accounts"));
            linkedAccount = snap.docs.find(d => String(d.data().dailyTxnId) === String(dailyTxnId));
        }

        if (isDelete) {
            if (linkedAccount) {
                await deleteDoc(doc(db, "accounts", linkedAccount.id));
                console.log('[AccountSync] Successfully deleted linked account entry:', linkedAccount.id);
            }
            return;
        }

        if (!newTxn || newTxn.type !== 'OPEN_ACCOUNT') {
            if (linkedAccount) {
                await deleteDoc(doc(db, "accounts", linkedAccount.id));
                console.log('[AccountSync] Deleted linked account entry because txn type changed:', linkedAccount.id);
            }
            return;
        }

        const accountData = {
            bankName: newTxn.bankName || newTxn.bank || '',
            accountNumber: newTxn.accountNumber || newTxn.extraDetails || '',
            accountHolderName: newTxn.accountHolderName || newTxn.customerName || newTxn.note || '',
            accountType: newTxn.accountType || 'Savings',
            openingDate: newTxn.date || new Date().toISOString().slice(0, 10),
            mobileNumber: newTxn.mobileNumber || '',
            dob: newTxn.dob || '',
            aadhar: newTxn.extraDetails || newTxn.aadhar || '',
            address: newTxn.address || '',
            idReference: newTxn.idReference || '',
            nomineeName: newTxn.nomineeName || '',
            status: 'Active',
            remarks: newTxn.remark || '',
            dailyTxnId: String(dailyTxnId),
            updated_at: new Date().toISOString()
        };

        if (linkedAccount) {
            await updateDoc(doc(db, "accounts", linkedAccount.id), accountData);
            console.log('[AccountSync] Successfully updated linked account entry:', linkedAccount.id);
        } else {
            accountData.created_at = new Date().toISOString();
            const res = await addDoc(collection(db, "accounts"), accountData);
            console.log('[AccountSync] Successfully created linked account entry ID:', res.id);
        }
    } catch (err) {
        console.error('[AccountSync] Error during sync:', err);
    }
}


const MASTER_TXN_TYPES = [
    { type: 'ALL', label: 'All Transactions', icon: 'account_balance_wallet', bg: 'bg-primary/10', text: 'text-primary', borderLeft: 'bg-primary' },
    { type: 'AEPS', label: 'AEPS', icon: 'fingerprint', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'MATM', label: 'Micro ATM', icon: 'credit_card', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'DEPOSIT', label: 'Money Transfer', icon: 'send', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'AADHAAR_DEPOSIT', label: 'Aadhaar Deposit', icon: 'fingerprint', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'WITHDRAWAL', label: 'Online Wdrl', icon: 'account_balance', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'QR_WITHDRAWAL', label: 'QR Withdrawal', icon: 'qr_code_scanner', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'CASH_WITHDRAWAL', label: 'Cash Wdrl (Bank)', icon: 'move_down', bg: 'bg-teal-50 dark:bg-teal-500/10', text: 'text-teal-700 dark:text-teal-400', borderLeft: 'bg-teal-500' },
    { type: 'CASH_DEPOSIT', label: 'Cash Dep (Bank)', icon: 'move_up', bg: 'bg-teal-50 dark:bg-teal-500/10', text: 'text-teal-700 dark:text-teal-400', borderLeft: 'bg-teal-500' },
    { type: 'PHOTOCOPY', label: 'Photocopy', icon: 'file_copy', bg: 'bg-indigo-50 dark:bg-indigo-500/10', text: 'text-indigo-700 dark:text-indigo-400', borderLeft: 'bg-indigo-500' },
    { type: 'PRINTOUT', label: 'Printout', icon: 'print', bg: 'bg-indigo-50 dark:bg-indigo-500/10', text: 'text-indigo-700 dark:text-indigo-400', borderLeft: 'bg-indigo-500' },
    { type: 'ONLINE_WORK', label: 'Online Work', icon: 'language', bg: 'bg-indigo-50 dark:bg-indigo-500/10', text: 'text-indigo-700 dark:text-indigo-400', borderLeft: 'bg-indigo-500' },
    { type: 'PASSPORT', label: 'Passport Photo', icon: 'photo_camera', bg: 'bg-indigo-50 dark:bg-indigo-500/10', text: 'text-indigo-700 dark:text-indigo-400', borderLeft: 'bg-indigo-500' },
    { type: 'LAMINATION', label: 'Lamination', icon: 'layers', bg: 'bg-indigo-50 dark:bg-indigo-500/10', text: 'text-indigo-700 dark:text-indigo-400', borderLeft: 'bg-indigo-500' },
    { type: 'PAN_CARD', label: 'PAN Card', icon: 'id_card', bg: 'bg-indigo-50 dark:bg-indigo-500/10', text: 'text-indigo-700 dark:text-indigo-400', borderLeft: 'bg-indigo-500' },
    { type: 'JIO_TOPUP', label: 'Jio Topup', icon: 'cell_tower', bg: 'bg-blue-50 dark:bg-blue-500/10', text: 'text-blue-700 dark:text-blue-400', borderLeft: 'bg-blue-500' },
    { type: 'JIO_RECHARGE', label: 'Jio Recharge', icon: 'phone_iphone', bg: 'bg-blue-50 dark:bg-blue-500/10', text: 'text-blue-700 dark:text-blue-400', borderLeft: 'bg-blue-500' },
    { type: 'DISHTV_RECHARGE', label: 'Dish TV', icon: 'tv', bg: 'bg-blue-50 dark:bg-blue-500/10', text: 'text-blue-700 dark:text-blue-400', borderLeft: 'bg-blue-500' },
    { type: 'MOBILE_RECHARGE', label: 'Mobile Recharge', icon: 'smartphone', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'LOAN_REPAYMENT', label: 'Loan Repay', icon: 'payments', bg: 'bg-blue-50 dark:bg-blue-500/10', text: 'text-blue-700 dark:text-blue-400', borderLeft: 'bg-blue-500' },
    { type: 'ELECTRICITY_BILL', label: 'Electricity Bill', icon: 'bolt', bg: 'bg-blue-50 dark:bg-blue-500/10', text: 'text-blue-700 dark:text-blue-400', borderLeft: 'bg-blue-500' },
    { type: 'GOLD_SIP', label: 'Gold SIP', icon: 'savings', bg: 'bg-amber-50 dark:bg-amber-500/10', text: 'text-amber-700 dark:text-amber-400', borderLeft: 'bg-amber-500' },
    { type: 'CSP_COMMISSION', label: 'CSP Comm', icon: 'account_balance', bg: 'bg-purple-50 dark:bg-purple-500/10', text: 'text-purple-700 dark:text-purple-400', borderLeft: 'bg-purple-500' },
    { type: 'CSP_SUBSCRIPTION', label: 'CSP Subscr', icon: 'subscriptions', bg: 'bg-orange-50 dark:bg-orange-500/10', text: 'text-orange-700 dark:text-orange-400', borderLeft: 'bg-orange-500' },
    { type: 'OPEN_ACCOUNT', label: 'Open Account', icon: 'person_add', bg: 'bg-cyan-50 dark:bg-cyan-500/10', text: 'text-cyan-700 dark:text-cyan-400', borderLeft: 'bg-cyan-500' },

    { type: 'DAILY_EXPENSE', label: 'Daily Expense', icon: 'receipt', bg: 'bg-rose-50 dark:bg-rose-500/10', text: 'text-rose-700 dark:text-rose-400', borderLeft: 'bg-rose-500' },
    { type: 'OTHER_INCOME', label: 'Other Income', icon: 'add_circle', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'INTEREST_INCOME', label: 'Interest Income', icon: 'trending_up', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'PROCESSING_FEE', label: 'Processing Fee', icon: 'receipt_long', bg: 'bg-cyan-50 dark:bg-cyan-500/10', text: 'text-cyan-700 dark:text-cyan-400', borderLeft: 'bg-cyan-500' },
    { type: 'FREE_DEPOSIT', label: 'Free Deposit', icon: 'input', bg: 'bg-slate-50 dark:bg-slate-500/10', text: 'text-slate-700 dark:text-slate-400', borderLeft: 'bg-slate-500' },
    { type: 'FREE_WITHDRAWAL', label: 'Free Wdrl', icon: 'output', bg: 'bg-slate-50 dark:bg-slate-500/10', text: 'text-slate-700 dark:text-slate-400', borderLeft: 'bg-slate-500' },
    { type: 'CREDIT_GIVEN', label: 'Credit Given', icon: 'person_remove', bg: 'bg-fuchsia-50 dark:bg-fuchsia-500/10', text: 'text-fuchsia-700 dark:text-fuchsia-400', borderLeft: 'bg-fuchsia-500' },
    { type: 'CREDIT_RECEIVED', label: 'Credit Recd', icon: 'person_add', bg: 'bg-fuchsia-50 dark:bg-fuchsia-500/10', text: 'text-fuchsia-700 dark:text-fuchsia-400', borderLeft: 'bg-fuchsia-500' },
    { type: 'CUST_MONEY_IN', label: 'Cust Money In', icon: 'wallet', bg: 'bg-lime-50 dark:bg-lime-500/10', text: 'text-lime-700 dark:text-lime-400', borderLeft: 'bg-lime-500' },
    { type: 'CUST_MONEY_OUT', label: 'Cust Money Out', icon: 'account_balance_wallet', bg: 'bg-lime-50 dark:bg-lime-500/10', text: 'text-lime-700 dark:text-lime-400', borderLeft: 'bg-lime-500' },
    { type: 'PENDING', label: 'Pending Net', icon: 'pending', bg: 'bg-amber-50 dark:bg-amber-500/10', text: 'text-amber-700 dark:text-amber-400', borderLeft: 'bg-amber-500' },
    { type: 'SETTLEMENT', label: 'Settlement', icon: 'published_with_changes', bg: 'bg-zinc-50 dark:bg-zinc-500/10', text: 'text-zinc-700 dark:text-zinc-400', borderLeft: 'bg-zinc-500' },
    { type: 'DAMAGED_CURRENCY', label: 'Damaged Curr', icon: 'money_off', bg: 'bg-rose-50 dark:bg-rose-500/10', text: 'text-rose-700 dark:text-rose-400', borderLeft: 'bg-rose-500' },
    { type: 'DAMAGED_RECOVERY', label: 'Damaged Recov', icon: 'attach_money', bg: 'bg-emerald-50 dark:bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-400', borderLeft: 'bg-emerald-500' },
    { type: 'ADD_CAPITAL', label: 'Add Capital', icon: 'account_balance', bg: 'bg-cyan-50 dark:bg-cyan-500/10', text: 'text-cyan-700 dark:text-cyan-400', borderLeft: 'bg-cyan-500' },
    { type: 'SHARE_WITHDRAWN', label: 'Share Wdrl', icon: 'exit_to_app', bg: 'bg-cyan-50 dark:bg-cyan-500/10', text: 'text-cyan-700 dark:text-cyan-400', borderLeft: 'bg-cyan-500' },
    { type: 'ONLINE_EXCHANGE', label: 'Online Exchange', icon: 'currency_exchange', bg: 'bg-indigo-50 dark:bg-indigo-500/10', text: 'text-indigo-600 dark:text-indigo-400', borderLeft: 'bg-indigo-500' },
    { type: 'CSP_WALLET_LOAD', label: 'CSP Wallet Load', icon: 'account_balance_wallet', bg: 'bg-teal-50 dark:bg-teal-500/10', text: 'text-teal-700 dark:text-teal-400', borderLeft: 'bg-teal-500' }
];

// Logic for Daily Transactions
async function initDailyTxn() {
    console.log('Initializing DailyTxn module...');

    // Ensure global entries listener is active
    if (typeof window._startGlobalEntriesListener === 'function') {
        window._startGlobalEntriesListener();
    }

    // Populate customer suggestions for Credit transactions
    const populateCustomerSuggestions = async () => {
        try {
            const txnType = document.getElementById('txn-type');
            const typeValue = txnType ? txnType.value : '';
            const isDeposit = typeValue === 'CUST_MONEY_IN' || typeValue === 'CUST_MONEY_OUT';
            
            const list = document.getElementById('customer-list');
            if (list) {
                list.innerHTML = ''; // Clear immediately before fetch to avoid race condition visual bug
            }

            const customers = await loadCustomers(isDeposit ? 'deposit_customers' : 'customers');
            
            if (list) {
                list.innerHTML = '';
                // Use a Set to avoid duplicates and ensure unique names
                const names = [...new Set(customers.map(c => c.name).filter(Boolean))];
                names.sort().forEach(name => {
                    const option = document.createElement('option');
                    option.value = name;
                    list.appendChild(option);
                });
                console.log(`[DailyTxn] Populated ${names.length} customer suggestions for ${isDeposit ? 'deposit_customers' : 'customers'}.`);
            }
        } catch (e) {
            console.error("[DailyTxn] Failed to populate customer suggestions:", e);
        }
    };
    populateCustomerSuggestions();

    // Check if user is logged in
    const isLoggedIn = (window.authGet && window.authGet('isLoggedIn') === 'true') || sessionStorage.getItem('isLoggedIn') === 'true';
    const isUnlocked = sessionStorage.getItem('dailyTxnUnlocked') === 'true';

    if (!isLoggedIn) {
        // Hide other navigation
        const restrictedLinks = document.querySelectorAll('.nav-link:not([href="daily-txn.html"]), #bottom-nav a:not([href="daily-txn.html"]), #logout-btn');
        restrictedLinks.forEach(link => { link.style.display = 'none'; });

        const authorSection = document.querySelector('.mt-auto.p-4.border-t');
        if (authorSection) authorSection.style.display = 'none';

        const backBtnSidebar = document.getElementById('back-to-login-sidebar');
        const backBtnBottom = document.getElementById('back-to-login-bottom');
        if (backBtnSidebar) backBtnSidebar.classList.remove('hidden');
        if (backBtnBottom) backBtnBottom.classList.remove('hidden');

        // Force PIN check if not unlocked this session
        const getSetting = window.getAppSetting || ((k, d) => localStorage.getItem(k) !== 'false');
        const pinEnabled = getSetting('security_pin_enabled_daily_txn', true);
        if (!isUnlocked && pinEnabled) {
            // Hide main content until unlocked
            const mainContent = document.querySelector('main');
            if (mainContent) mainContent.style.opacity = '0';

            window.showSecurityPIN('Daily Transactions', () => {
                sessionStorage.setItem('dailyTxnUnlocked', 'true');
                if (mainContent) {
                    mainContent.style.opacity = '1';
                    mainContent.style.transition = 'opacity 0.5s ease';
                }
            }, () => {
                // If cancelled, go back to login
                window.location.href = 'index.html';
            });
        }
    }
    const form = document.getElementById('daily-txn-form');
    if (!form) {
        console.warn('Daily Txn form not found on this page.');
        return;
    }

    // --- Branch Selector ---
    (() => {
        const branchBtns = document.querySelectorAll('.branch-btn');
        const savedBranch = localStorage.getItem('selected_branch') || 'Branch-1';

        const updateBranchUI = (activeBranch) => {
            branchBtns.forEach(btn => {
                const isActive = btn.dataset.branch === activeBranch;
                btn.className = `branch-btn flex-1 sm:flex-initial text-center whitespace-nowrap px-4 py-1.5 rounded-xl text-xs font-black tracking-widest uppercase transition-all duration-200 focus:outline-none ${
                    isActive
                        ? (activeBranch === 'Branch-2'
                            ? 'bg-amber-500 text-white shadow-md shadow-amber-500/30'
                            : 'bg-primary text-white shadow-md shadow-primary/30')
                        : 'text-slate-500 dark:text-slate-400 hover:bg-primary/10'
                }`;
            });
        };

        updateBranchUI(savedBranch);

        branchBtns.forEach(btn => {
            btn.addEventListener('click', () => {
                const branch = btn.dataset.branch;
                localStorage.setItem('selected_branch', branch);
                updateBranchUI(branch);
            });
        });
    })();
    // --- End Branch Selector ---

    const tableBody = document.getElementById('daily-txn-table-body');
    let currentTxnsForDownload = []; // For export
    const txnAmount = document.getElementById('txn-amount');
    const amountLabel = document.getElementById('amount-label');
    const txnRemaining = document.getElementById('txn-remaining');
    const remainingContainer = document.getElementById('remaining-field-container');
    const txnType = document.getElementById('txn-type');
    const txnNote = document.getElementById('txn-note');
    const txnRemark = document.getElementById('txn-remark');
    const txnExpenseType = document.getElementById('txn-expense-type');
    const txnAddress = document.getElementById('txn-address');
    const txnVillageId = document.getElementById('txn-village-id');
    const customVillageContainer = document.getElementById('custom-village-select-container');
    const customVillageSelectedBox = document.getElementById('custom-village-selected-box');
    const customVillageSearch = document.getElementById('custom-village-search');
    const customVillageArrow = document.getElementById('custom-village-arrow');
    const customVillageDropdown = document.getElementById('custom-village-dropdown');
    const customVillageList = document.getElementById('custom-village-list');
    const customVillageAddNewBtn = document.getElementById('custom-village-add-new-btn');
    const txnLoanCompany = document.getElementById('txn-loan-company');
    const txnCharges = document.getElementById('txn-charges');
    const txnChargesType = document.getElementById('txn-charges-type');
    const txnProviderCharge = document.getElementById('txn-provider-charge');
    const providerChargeContainer = document.getElementById('provider-charge-container');
    const txnConditional = document.getElementById('txn-conditional');
    const txnProvider = document.getElementById('txn-provider');
    const txnQrWallet = document.getElementById('txn-qr-wallet');
    const txnDepositBy = document.getElementById('txn-depositby');
    const depositByContainer = document.getElementById('depositby-field-container');
    const txnReceivedIn = document.getElementById('txn-receivedin');
    const receivedInContainer = document.getElementById('receivedin-field-container');
    const txnChargesAccount = document.getElementById('txn-charges-account');
    const chargesAccountContainer = document.getElementById('charges-account-container');
    const conditionalLabel = document.getElementById('conditional-label');
    const conditionalContainer = document.getElementById('conditional-field-container');
    const providerContainer = document.getElementById('provider-field-container');
    const txnReason = document.getElementById('txn-reason');
    const reasonFieldContainer = document.getElementById('reason-field-container');
    const qrWalletContainer = document.getElementById('qr-wallet-field-container');
    const amountFieldContainer = document.getElementById('amount-field-container');
    const noteFieldContainer = document.getElementById('note-field-container');
    const remarkFieldContainer = document.getElementById('remark-field-container');
    const addressFieldContainer = document.getElementById('address-field-container');
    const loanCompanyFieldContainer = document.getElementById('loan-company-field-container');
    const txnBank = document.getElementById('txn-bank');
    const txnBankWrapper = document.getElementById('txn-bank-name-wrapper');
    const txnBankBox = document.getElementById('txn-bank-box');
    const txnBankInputLogo = document.getElementById('txn-bank-input-logo');
    const txnBankArrow = document.getElementById('txn-bank-arrow');
    const txnBankDropdown = document.getElementById('txn-bank-name-dropdown');
    const bankContainer = document.getElementById('bank-field-container');
    const txnMethod = document.getElementById('txn-method');
    const methodContainer = document.getElementById('method-field-container');
    const chargesFieldContainer = document.getElementById('charges-field-container');
    const chargesModeContainer = document.getElementById('charges-mode-container');
    const txnQuantity = document.getElementById('txn-quantity');
    const quantityFieldContainer = document.getElementById('quantity-field-container');
    const quantityLabel = document.getElementById('quantity-label');
    const txnLaminationSize = document.getElementById('txn-lamination-size');
    const laminationSizeContainer = document.getElementById('lamination-size-container');
    const txnDateText = document.getElementById('current-date-text');
    const txnViewDate = document.getElementById('txn-view-date');
    const txnEditDate = document.getElementById('txn-edit-date');
    const txnEditTime = document.getElementById('txn-edit-time');
    const editDateContainer = document.getElementById('edit-date-container');
    const editTimeContainer = document.getElementById('edit-time-container');

    if (txnBank && txnBankDropdown) {
        const PRIORITY_BANK_IDS = ['crgb', 'sbi', 'ippb', 'bob', 'uco', 'union', 'airtel', 'fino', 'indian', 'jsb'];
        const PRIORITY_VALUE_OVERRIDE = {
            crgb: 'CGB',
            sbi: 'SBI',
            ippb: 'IPPB',
            bob: 'BOB',
            uco: 'UCO',
            union: 'UBI',
            airtel: 'Airtel',
            fino: 'Fino',
            indian: 'Indian',
            jsb: 'JSB'
        };
        const orderedCatalog = [
            ...PRIORITY_BANK_IDS.map(id => BANK_CATALOG.find(b => b.id === id)).filter(Boolean),
            ...BANK_CATALOG.filter(b => b.id !== 'other' && !PRIORITY_BANK_IDS.includes(b.id))
        ];
        const BANK_ITEMS = orderedCatalog.map(b => ({
            id: b.id,
            name: b.name,
            short: b.short,
            value: PRIORITY_VALUE_OVERRIDE[b.id] || b.short || b.name,
            searchText: `${b.name} ${b.short} ${b.id} ${(b.aliases || []).join(' ')} ${PRIORITY_VALUE_OVERRIDE[b.id] || ''}`.toLowerCase()
        }));

        let _bankHighlightIdx = -1;

        const updateBankInputLogo = () => {
            if (!txnBankInputLogo) return;
            const raw = (txnBank.value || '').trim();
            const meta = findBankMeta(raw);
            if (meta && meta.id !== 'other') {
                txnBankInputLogo.innerHTML = renderBankLogoHtml(meta.id, 'size-5', 'rounded-md');
            } else {
                txnBankInputLogo.innerHTML = '<span class="material-symbols-outlined text-base text-slate-400">account_balance</span>';
            }
        };

        const renderBankNameDropdown = (filterText = '') => {
            const term = (filterText || '').trim().toLowerCase();
            const isExactCurrent = BANK_ITEMS.some(item =>
                item.value.toLowerCase() === term || item.name.toLowerCase() === term
            );
            const filtered = (!term || isExactCurrent)
                ? BANK_ITEMS
                : BANK_ITEMS.filter(item => item.searchText.includes(term));

            txnBankDropdown.innerHTML = '';
            if (!filtered.length) {
                txnBankDropdown.innerHTML = `<div class="px-3 py-2.5 text-xs text-slate-400 text-center">Using custom bank: "<span class="font-bold text-slate-700 dark:text-slate-200">${escapeMabHtml(filterText.trim())}</span>"</div>`;
                _bankHighlightIdx = -1;
                return;
            }

            if (_bankHighlightIdx >= filtered.length) _bankHighlightIdx = 0;

            filtered.forEach((item, idx) => {
                const isSelected = txnBank.value.trim().toLowerCase() === item.value.toLowerCase() || txnBank.value.trim().toLowerCase() === item.name.toLowerCase();
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.dataset.bankVal = item.value;
                btn.className = `w-full px-3 py-2 text-left transition-colors flex items-center gap-2.5 ${
                    idx === _bankHighlightIdx
                        ? 'bg-primary/15 text-primary dark:text-purple-200'
                        : (isSelected ? 'bg-primary/10 text-primary dark:text-purple-300' : 'hover:bg-primary/10 text-slate-800 dark:text-slate-100')
                }`;
                btn.innerHTML = `
                    ${renderBankLogoHtml(item.id, 'size-7', 'rounded-lg')}
                    <div class="min-w-0 flex-1">
                        <div class="text-xs font-bold truncate">${escapeMabHtml(item.value)} <span class="text-[10px] font-medium text-slate-400">&bull; ${escapeMabHtml(item.name)}</span></div>
                    </div>
                    ${isSelected ? '<span class="material-symbols-outlined text-sm text-primary shrink-0">check_circle</span>' : ''}
                `;
                btn.onmousedown = (e) => {
                    e.preventDefault();
                    txnBank.value = item.value;
                    updateBankInputLogo();
                    txnBankDropdown.classList.add('hidden');
                    if (txnBankArrow) txnBankArrow.classList.remove('rotate-180');
                    _bankHighlightIdx = -1;
                };
                txnBankDropdown.appendChild(btn);
            });
        };

        const openBankNameDropdown = () => {
            if (txnBank.disabled) return;
            renderBankNameDropdown(txnBank.value);
            txnBankDropdown.classList.remove('hidden');
            if (txnBankArrow) txnBankArrow.classList.add('rotate-180');
        };

        const closeBankNameDropdown = () => {
            txnBankDropdown.classList.add('hidden');
            if (txnBankArrow) txnBankArrow.classList.remove('rotate-180');
            _bankHighlightIdx = -1;
        };

        if (txnBankBox) {
            txnBankBox.addEventListener('click', () => {
                if (txnBankDropdown.classList.contains('hidden')) {
                    openBankNameDropdown();
                }
                txnBank.focus();
            });
        }

        txnBank.addEventListener('focus', () => {
            openBankNameDropdown();
        });

        txnBank.addEventListener('input', () => {
            updateBankInputLogo();
            _bankHighlightIdx = 0;
            renderBankNameDropdown(txnBank.value);
            txnBankDropdown.classList.remove('hidden');
            if (txnBankArrow) txnBankArrow.classList.add('rotate-180');
        });

        txnBank.addEventListener('keydown', (e) => {
            const items = Array.from(txnBankDropdown.querySelectorAll('button[data-bank-val]'));
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (txnBankDropdown.classList.contains('hidden')) {
                    openBankNameDropdown();
                } else if (items.length) {
                    _bankHighlightIdx = (_bankHighlightIdx + 1) % items.length;
                    renderBankNameDropdown(txnBank.value);
                    txnBankDropdown.querySelectorAll('button[data-bank-val]')[_bankHighlightIdx]?.scrollIntoView({ block: 'nearest' });
                }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (items.length) {
                    _bankHighlightIdx = (_bankHighlightIdx <= 0 ? items.length - 1 : _bankHighlightIdx - 1);
                    renderBankNameDropdown(txnBank.value);
                    txnBankDropdown.querySelectorAll('button[data-bank-val]')[_bankHighlightIdx]?.scrollIntoView({ block: 'nearest' });
                }
            } else if (e.key === 'Enter' && !txnBankDropdown.classList.contains('hidden') && _bankHighlightIdx >= 0 && items[_bankHighlightIdx]) {
                e.preventDefault();
                txnBank.value = items[_bankHighlightIdx].dataset.bankVal;
                updateBankInputLogo();
                closeBankNameDropdown();
            } else if (e.key === 'Escape' && !txnBankDropdown.classList.contains('hidden')) {
                e.preventDefault();
                e.stopPropagation();
                closeBankNameDropdown();
            }
        });

        txnBank.addEventListener('blur', () => {
            setTimeout(() => {
                closeBankNameDropdown();
                updateBankInputLogo();
            }, 150);
        });

        window.updateTxnBankInputLogo = updateBankInputLogo;
    }

    // --- Searchable Village Master Dropdown for Transaction Entry ---
    let _activeMasterVillages = [];
    let _villageDropdownHighlightIdx = -1;
    let _isVillageModalOpening = false;

    const selectVillageInForm = (village) => {
        if (!village) return;
        if (txnVillageId) txnVillageId.value = village.id || '';
        if (txnAddress) txnAddress.value = village.name || '';
        if (customVillageSearch) {
            customVillageSearch.value = village.name || '';
            customVillageSearch.classList.remove('border-rose-500', 'ring-2', 'ring-rose-500');
        }
        if (customVillageSelectedBox) {
            customVillageSelectedBox.classList.remove('border-rose-500', 'ring-2', 'ring-rose-500');
        }
    };

    const closeVillageDropdown = ({ commitExactOrRevert = true } = {}) => {
        if (customVillageDropdown) customVillageDropdown.classList.add('hidden');
        if (customVillageArrow) customVillageArrow.classList.remove('rotate-180');
        _villageDropdownHighlightIdx = -1;
        if (!commitExactOrRevert || !customVillageSearch) return;

        const typed = customVillageSearch.value.trim();
        if (!typed) {
            if (txnAddress) txnAddress.value = '';
            if (txnVillageId) txnVillageId.value = '';
            return;
        }
        // Check if already selected and matches
        if (txnVillageId && txnVillageId.value && txnAddress && normalizeVillageName(txnAddress.value) === normalizeVillageName(typed)) {
            customVillageSearch.value = txnAddress.value;
            return;
        }
        // Try exact match in active master villages
        const exact = _activeMasterVillages.find(v => normalizeVillageName(v.name) === normalizeVillageName(typed));
        if (exact) {
            selectVillageInForm(exact);
            return;
        }
        // Preserve unlinked legacy address only when editing a historical transaction without villageId
        if (editingTxnId && txnVillageId && !txnVillageId.value && txnAddress && normalizeVillageName(txnAddress.value) === normalizeVillageName(typed)) {
            return;
        }
        // Otherwise revert display back to valid selected value (or empty)
        customVillageSearch.value = (txnAddress && txnAddress.value) ? txnAddress.value : '';
    };

    const renderVillageDropdownItems = (filterText = '') => {
        if (!customVillageList) return;
        const term = normalizeVillageName(filterText);
        const filtered = term
            ? _activeMasterVillages.filter(v => {
                const hay = [v.name, v.gramPanchayat, v.district, v.pinCode].filter(Boolean).join(' ').toLowerCase();
                return hay.includes(term);
            })
            : _activeMasterVillages;

        customVillageList.innerHTML = '';
        if (filtered.length === 0) {
            const emptyDiv = document.createElement('div');
            emptyDiv.className = 'px-3 py-3 text-center text-xs text-slate-400 font-medium';
            emptyDiv.textContent = _activeMasterVillages.length === 0
                ? 'No villages added yet. Click "+ Add New Village" below.'
                : `No match for "${filterText.trim()}". Use "+ Add New Village" below.`;
            customVillageList.appendChild(emptyDiv);
            _villageDropdownHighlightIdx = -1;
            return;
        }

        filtered.forEach((v, idx) => {
            const isSelected = txnVillageId && String(txnVillageId.value) === String(v.id);
            const item = document.createElement('button');
            item.type = 'button';
            item.dataset.villageId = v.id;
            const metaParts = [v.gramPanchayat, v.district, v.pinCode].filter(Boolean);
            const metaStr = metaParts.join(' · ');
            item.className = `w-full px-3 py-2 text-left transition-colors flex items-center justify-between gap-2 ${
                idx === _villageDropdownHighlightIdx
                    ? 'bg-primary/15 text-primary dark:text-purple-200'
                    : (isSelected ? 'bg-primary/10 text-primary dark:text-purple-300' : 'hover:bg-primary/10 text-slate-800 dark:text-slate-100')
            }`;
            item.innerHTML = `
                <div class="min-w-0 flex-1">
                    <div class="text-sm font-black tracking-tight text-slate-900 dark:text-white truncate">${escapeVillageHtml(v.name)}</div>
                    ${metaStr ? `<div class="text-[10px] font-medium text-slate-400/90 leading-tight mt-0.5 truncate">${escapeVillageHtml(metaStr)}</div>` : ''}
                </div>
                ${isSelected ? '<span class="material-symbols-outlined text-sm text-primary shrink-0">check_circle</span>' : ''}
            `;
            item.onmousedown = (e) => {
                e.preventDefault();
                selectVillageInForm(v);
                closeVillageDropdown({ commitExactOrRevert: false });
            };
            customVillageList.appendChild(item);
        });
    };

    const openVillageDropdown = () => {
        if (!customVillageDropdown || (customVillageSearch && customVillageSearch.disabled)) return;
        const currentIsValid = txnVillageId && txnVillageId.value && txnAddress && normalizeVillageName(customVillageSearch?.value) === normalizeVillageName(txnAddress.value);
        renderVillageDropdownItems(currentIsValid ? '' : (customVillageSearch?.value || ''));
        customVillageDropdown.classList.remove('hidden');
        if (customVillageArrow) customVillageArrow.classList.add('rotate-180');
    };

    if (customVillageSelectedBox && customVillageSearch) {
        customVillageSelectedBox.onclick = (e) => {
            if (customVillageSearch.disabled) return;
            if (e.target === customVillageSearch) {
                if (customVillageDropdown && customVillageDropdown.classList.contains('hidden')) openVillageDropdown();
                return;
            }
            if (customVillageDropdown && customVillageDropdown.classList.contains('hidden')) {
                customVillageSearch.focus();
                openVillageDropdown();
            } else {
                closeVillageDropdown();
            }
        };

        customVillageSearch.onfocus = () => {
            if (customVillageSearch.disabled) return;
            customVillageSearch.select();
            openVillageDropdown();
        };

        customVillageSearch.oninput = (e) => {
            _villageDropdownHighlightIdx = 0;
            renderVillageDropdownItems(e.target.value);
            if (customVillageDropdown && customVillageDropdown.classList.contains('hidden')) {
                customVillageDropdown.classList.remove('hidden');
                if (customVillageArrow) customVillageArrow.classList.add('rotate-180');
            }
        };

        customVillageSearch.onkeydown = (e) => {
            if (!customVillageDropdown || customVillageDropdown.classList.contains('hidden')) {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    openVillageDropdown();
                }
                return;
            }
            const itemBtns = customVillageList ? Array.from(customVillageList.querySelectorAll('button[data-village-id]')) : [];
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (itemBtns.length > 0) {
                    _villageDropdownHighlightIdx = (_villageDropdownHighlightIdx + 1) % itemBtns.length;
                    renderVillageDropdownItems(customVillageSearch.value);
                    const targetEl = customVillageList.querySelectorAll('button[data-village-id]')[_villageDropdownHighlightIdx];
                    if (targetEl) targetEl.scrollIntoView({ block: 'nearest' });
                }
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (itemBtns.length > 0) {
                    _villageDropdownHighlightIdx = (_villageDropdownHighlightIdx <= 0 ? itemBtns.length - 1 : _villageDropdownHighlightIdx - 1);
                    renderVillageDropdownItems(customVillageSearch.value);
                    const targetEl = customVillageList.querySelectorAll('button[data-village-id]')[_villageDropdownHighlightIdx];
                    if (targetEl) targetEl.scrollIntoView({ block: 'nearest' });
                }
            } else if (e.key === 'Enter') {
                if (_villageDropdownHighlightIdx >= 0 && itemBtns[_villageDropdownHighlightIdx]) {
                    e.preventDefault();
                    const vid = itemBtns[_villageDropdownHighlightIdx].dataset.villageId;
                    const chosen = _activeMasterVillages.find(v => String(v.id) === String(vid));
                    if (chosen) {
                        selectVillageInForm(chosen);
                        closeVillageDropdown({ commitExactOrRevert: false });
                    }
                }
            } else if (e.key === 'Escape') {
                e.preventDefault();
                closeVillageDropdown();
            }
        };

        customVillageSearch.onblur = () => {
            setTimeout(() => {
                const modalEl = document.getElementById('village-master-modal');
                const isModalOpen = modalEl && !modalEl.classList.contains('hidden');
                if (!_isVillageModalOpening && !isModalOpen) {
                    closeVillageDropdown({ commitExactOrRevert: true });
                } else if (!isModalOpen) {
                    _isVillageModalOpening = false;
                }
            }, 180);
        };
    }

    if (customVillageAddNewBtn) {
        const triggerAddVillage = (e) => {
            e.preventDefault();
            e.stopPropagation();
            _isVillageModalOpening = true;
            const rawSearch = customVillageSearch ? customVillageSearch.value.trim() : '';
            const currentSelectedName = txnAddress ? txnAddress.value.trim() : '';
            const seedName = (rawSearch && normalizeVillageName(rawSearch) !== normalizeVillageName(currentSelectedName)) ? rawSearch : '';
            closeVillageDropdown({ commitExactOrRevert: false });

            openVillageModal({
                mode: 'add',
                initialName: seedName,
                onSuccess: (createdVillage) => {
                    _isVillageModalOpening = false;
                    if (createdVillage) {
                        selectVillageInForm(createdVillage);
                        // Keep focus flow moving forward cleanly
                        setTimeout(() => {
                            if (txnLoanCompany && !loanCompanyFieldContainer?.classList.contains('hidden')) {
                                txnLoanCompany.focus();
                            } else if (txnConditional && !conditionalContainer?.classList.contains('hidden')) {
                                txnConditional.focus();
                            } else if (txnCharges && !chargesFieldContainer?.classList.contains('hidden')) {
                                txnCharges.focus();
                            }
                        }, 50);
                    }
                }
            });

            // Reset opening flag if modal is dismissed without save
            const modalCancel = document.getElementById('vm-modal-cancel');
            const modalClose = document.getElementById('vm-modal-close');
            const modalBackdrop = document.getElementById('vm-modal-backdrop');
            [modalCancel, modalClose, modalBackdrop].forEach(btn => {
                if (btn) {
                    btn.addEventListener('click', () => { _isVillageModalOpening = false; }, { once: true });
                }
            });
        };
        customVillageAddNewBtn.onmousedown = triggerAddVillage;
        customVillageAddNewBtn.onclick = triggerAddVillage;
    }

    subscribeVillages((allVillages) => {
        _activeMasterVillages = (allVillages || []).filter(v => v.active !== false && !v.mergedIntoId);
        // Keep currently selected village name synced if edited/renamed in Village Master
        if (txnVillageId && txnVillageId.value) {
            const match = (allVillages || []).find(v => String(v.id) === String(txnVillageId.value));
            if (match && txnAddress && customVillageSearch) {
                txnAddress.value = match.name;
                customVillageSearch.value = match.name;
            }
        }
        if (customVillageDropdown && !customVillageDropdown.classList.contains('hidden')) {
            renderVillageDropdownItems(customVillageSearch ? customVillageSearch.value : '');
        }
    });

    // Prevent ArrowUp / ArrowDown and mouse wheel from incrementing/decrementing amount fields
    const amountInputs = [txnAmount, txnRemaining, txnCharges, txnProviderCharge, txnQuantity].filter(Boolean);
    amountInputs.forEach(input => {
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault();
            }
        });
        input.addEventListener('wheel', (e) => {
            e.preventDefault();
        }, { passive: false });
    });
    document.addEventListener('keydown', (e) => {
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target && e.target.type === 'number') {
            e.preventDefault();
        }
    }, { capture: true });
    document.addEventListener('wheel', (e) => {
        if (e.target && e.target.type === 'number' && document.activeElement === e.target) {
            e.preventDefault();
        }
    }, { passive: false, capture: true });

    const pendingSelectContainer = document.getElementById('pending-select-container');
    const txnPendingSelect = document.getElementById('txn-pending-select');
    const pendingCountBadge = document.getElementById('pending-count-badge');
    const txnOriginalPendingId = document.getElementById('txn-original-pending-id');
    const txnPendingCustomerSelect = document.getElementById('txn-pending-customer-select');
    const txnCreditCustomerSelect = document.getElementById('txn-credit-customer-select');
    let _activePendingList = [];
    let _allPendingCustomersList = [];
    let _creditBookCustomersList = [];
    let _creditBookLoadingPromise = null;

    const renderCreditCustomerDropdownOptions = () => {
        if (!txnCreditCustomerSelect) return;
        const currentVal = txnCreditCustomerSelect.value;
        txnCreditCustomerSelect.innerHTML = '<option value="">-- Select Customer --</option>';

        const sorted = [...(_creditBookCustomersList || [])].sort((a, b) => a.name.localeCompare(b.name));
        sorted.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c.name;
            if (c.due > 0.01) {
                const amtStr = Math.round(c.due * 100) / 100;
                opt.textContent = `${c.name} (Due: ₹${amtStr.toLocaleString('en-IN')})`;
            } else {
                opt.textContent = c.name;
            }
            txnCreditCustomerSelect.appendChild(opt);
        });

        const addNewOpt = document.createElement('option');
        addNewOpt.value = '__NEW__';
        addNewOpt.textContent = '+ Add New Customer';
        txnCreditCustomerSelect.appendChild(addNewOpt);

        if (currentVal === '__NEW__') {
            txnCreditCustomerSelect.value = '__NEW__';
        } else if (currentVal) {
            const exact = sorted.find(c => c.name === currentVal) || sorted.find(c => c.name.toLowerCase() === currentVal.toLowerCase());
            if (exact) txnCreditCustomerSelect.value = exact.name;
        }
    };

    const populateCreditCustomerDropdown = async (forceRefresh = false) => {
        if (!txnCreditCustomerSelect) return;
        if (!forceRefresh && _creditBookCustomersList.length > 0) {
            renderCreditCustomerDropdownOptions();
            return _creditBookCustomersList;
        }
        if (_creditBookLoadingPromise && !forceRefresh) {
            return _creditBookLoadingPromise;
        }
        _creditBookLoadingPromise = (async () => {
            try {
                const [customers, credits] = await Promise.all([
                    loadCustomers('customers'),
                    loadCredits()
                ]);
                const dueByCustId = new Map();
                (credits || []).forEach(cr => {
                    const cid = String(cr.customerId || '');
                    if (!cid) return;
                    const given = parseFloat(cr.amount || 0);
                    const paid = parseFloat(cr.paid || 0);
                    dueByCustId.set(cid, (dueByCustId.get(cid) || 0) + (given - paid));
                });

                const byKey = new Map();
                (customers || []).forEach(c => {
                    const cleanName = String(c.name || '').replace(/\s+/g, ' ').trim();
                    if (!cleanName) return;
                    const key = cleanName.toLowerCase();
                    const due = dueByCustId.get(String(c.id || c.firebaseId || '')) || 0;
                    if (!byKey.has(key)) {
                        byKey.set(key, { name: cleanName, due });
                    } else {
                        byKey.get(key).due += due;
                    }
                });

                _creditBookCustomersList = Array.from(byKey.values());
                renderCreditCustomerDropdownOptions();
            } catch (e) {
                console.error('[DailyTxn] Failed to load Credit Book customers:', e);
                renderCreditCustomerDropdownOptions();
            } finally {
                _creditBookLoadingPromise = null;
            }
            return _creditBookCustomersList;
        })();
        return _creditBookLoadingPromise;
    };
    populateCreditCustomerDropdown();

    const populatePendingAddCustomerDropdown = () => {
        if (!txnPendingCustomerSelect) return;
        const currentVal = txnPendingCustomerSelect.value;
        txnPendingCustomerSelect.innerHTML = '<option value="">-- Select Customer --</option>';

        const sorted = [...(_allPendingCustomersList || [])].sort((a, b) => a.name.localeCompare(b.name));
        sorted.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c.name;
            if (c.netPending > 0.01) {
                const amtStr = parseFloat(c.netPending || 0).toLocaleString('en-IN');
                opt.textContent = `${c.name} (Pending: ₹${amtStr})`;
            } else {
                opt.textContent = c.name;
            }
            txnPendingCustomerSelect.appendChild(opt);
        });

        const addNewOpt = document.createElement('option');
        addNewOpt.value = '__NEW__';
        addNewOpt.textContent = '+ Add New Customer';
        txnPendingCustomerSelect.appendChild(addNewOpt);

        if (currentVal === '__NEW__' || (currentVal && sorted.some(c => c.name === currentVal))) {
            txnPendingCustomerSelect.value = currentVal;
        }
    };

    const populateActivePendingDropdown = () => {
        if (!txnPendingSelect) return;
        const currentVal = txnPendingSelect.value;
        txnPendingSelect.innerHTML = '<option value="">-- Select Active Pending Customer --</option>';

        if (!_activePendingList || _activePendingList.length === 0) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.disabled = true;
            opt.textContent = 'No active pending records found';
            txnPendingSelect.appendChild(opt);
        } else {
            _activePendingList.forEach(item => {
                const opt = document.createElement('option');
                opt.value = item.id;
                const amtStr = parseFloat(item.amount || 0).toLocaleString('en-IN');
                const cust = item.customerName || item.note || 'Unnamed';
                const acct = item.depositBy || 'online';
                const dt = item.date || '';
                opt.textContent = `${cust} - ₹${amtStr} (${acct}${dt ? ' | ' + dt : ''})`;
                txnPendingSelect.appendChild(opt);
            });
        }

        if (pendingCountBadge) {
            pendingCountBadge.textContent = `${_activePendingList ? _activePendingList.length : 0} Active`;
        }

        if (currentVal && _activePendingList.some(p => p.id === currentVal)) {
            txnPendingSelect.value = currentVal;
        }
    };

    const initActivePendingListener = () => {
        try {
            const qPending = query(
                collection(db, 'daily_transactions'),
                where('type', 'in', ['PENDING_ADD', 'PENDING_REMOVE'])
            );
            onSnapshot(qPending, (snapshot) => {
                const byCustomer = new Map();
                snapshot.forEach(docSnap => {
                    const data = docSnap.data();
                    if (data && data.pendingArchived === true) return;
                    const rawName = (data.customerName || data.note || 'Unnamed').trim() || 'Unnamed';
                    const key = rawName.toLowerCase();
                    if (!byCustomer.has(key)) {
                        byCustomer.set(key, {
                            key,
                            name: rawName,
                            totalAdded: 0,
                            totalRemoved: 0,
                            latestAdd: null,
                            latestTime: 0
                        });
                    }
                    const g = byCustomer.get(key);
                    const amt = parseFloat(data.amount || 0);
                    const ts = data.timestamp?.seconds || (data.date ? new Date(data.date).getTime() / 1000 : 0);
                    if (data.type === 'PENDING_ADD') {
                        g.totalAdded += amt;
                        if (!g.latestAdd || ts >= g.latestTime) {
                            g.latestAdd = { id: docSnap.id, ...data };
                            g.latestTime = ts;
                        }
                    } else if (data.type === 'PENDING_REMOVE') {
                        g.totalRemoved += amt;
                    }
                });

                const list = [];
                const allCustomers = [];
                byCustomer.forEach(g => {
                    const remaining = Math.round((g.totalAdded - g.totalRemoved) * 100) / 100;
                    allCustomers.push({
                        name: g.name,
                        netPending: remaining > 0.01 ? remaining : 0,
                        latestTime: g.latestTime
                    });
                    if (remaining > 0.01 && g.latestAdd) {
                        list.push({
                            ...g.latestAdd,
                            customerName: g.name,
                            amount: remaining
                        });
                    }
                });

                list.sort((a, b) => {
                    const timeA = a.timestamp?.seconds || (a.date ? new Date(a.date).getTime() / 1000 : 0);
                    const timeB = b.timestamp?.seconds || (b.date ? new Date(b.date).getTime() / 1000 : 0);
                    return timeB - timeA;
                });
                _activePendingList = list;
                _allPendingCustomersList = allCustomers;
                populateActivePendingDropdown();
                populatePendingAddCustomerDropdown();
            }, (err) => {
                console.error('[DailyTxn] Active pending listener error:', err);
            });
        } catch(err) {
            console.error('[DailyTxn] Failed to setup active pending listener:', err);
        }
    };
    initActivePendingListener();

    if (txnPendingCustomerSelect) {
        txnPendingCustomerSelect.addEventListener('change', (e) => {
            const selected = e.target.value;
            if (!txnNote) return;
            if (selected === '__NEW__') {
                txnNote.value = '';
                txnNote.classList.remove('hidden');
                txnNote.placeholder = 'Enter new customer name...';
                txnNote.focus();
            } else if (selected) {
                txnNote.value = selected;
                txnNote.classList.add('hidden');
            } else {
                txnNote.value = '';
                txnNote.classList.add('hidden');
            }
        });
    }

    if (txnCreditCustomerSelect) {
        txnCreditCustomerSelect.addEventListener('change', (e) => {
            const selected = e.target.value;
            if (!txnNote) return;
            if (selected === '__NEW__') {
                txnNote.value = '';
                txnNote.classList.remove('hidden');
                txnNote.placeholder = 'Enter new customer name...';
                txnNote.focus();
            } else if (selected) {
                txnNote.value = selected;
                txnNote.classList.add('hidden');
            } else {
                txnNote.value = '';
                txnNote.classList.add('hidden');
            }
        });
    }

    if (txnPendingSelect) {
        txnPendingSelect.addEventListener('change', (e) => {
            const selectedId = e.target.value;
            if (!selectedId) {
                if (txnOriginalPendingId) txnOriginalPendingId.value = '';
                return;
            }
            const item = _activePendingList.find(p => p.id === selectedId);
            if (item) {
                if (txnOriginalPendingId) txnOriginalPendingId.value = item.id;
                if (txnNote) txnNote.value = item.customerName || item.note || '';
                if (txnAmount) txnAmount.value = item.amount || '';
                if (txnBank) txnBank.value = item.bankName || 'General Bank';
                if (window.updateTxnBankInputLogo) window.updateTxnBankInputLogo();
                if (txnDepositBy && item.depositBy) {
                    txnDepositBy.value = item.depositBy;
                }
            }
        });
    }

    const deleteModal = document.getElementById('delete-modal');
    const cancelDeleteBtn = document.getElementById('cancel-delete');
    const confirmDeleteBtn = document.getElementById('confirm-delete');

    let editingTxnId = null;
    let editingTxnTimestamp = null;
    let deletingTxnId = null;
    let unsubscribe = null;
    let currentSelectedDate = new Date().getFullYear() + '-' + String(new Date().getMonth() + 1).padStart(2, '0') + '-' + String(new Date().getDate()).padStart(2, '0');
    let allTxnsForDate = [];
    let currentTxnFilter = 'ALL';
    let currentAccountFilter = 'ALL';
    window.currentAccountFilter = 'ALL';

    const accDisplayNames = {
        'online_p1': 'online(parsu)',
        'online_p2': 'online(shop)',
        'online_p3': 'online(dalai)',
        'airtel_1': 'Airtel(parsu)',
        'airtel_2': 'Airtel(dalai)',
        'roinet_1': 'Roinet(parsu)',
        'roinet_2': 'Roinet(dalai)',
        'spicemoney': 'SpiceMoney',
        'crgb': 'CGB BC (Parsu)',
        'cgb': 'CGB BC (Parsu)',
        'cgb_1': 'CGB BC (Parsu)',
        'cgb_2': 'CGB BC (Dalai)'
    };
    let currentStartCash = 0;
    let currentStartOnline = 0;
    let currentAvailableCash = 0; // Tracks live cash for validation
    let currentAvailableOnline = 0; // Tracks live online for validation
    let currentAvailableJio = 0; // Tracks live Jio balance for validation
    let currentAvailableDamaged = 0; // Tracks live damaged currency for validation
    let currentAvailableCrgb = 0; // Tracks live CRGB BC balance for validation
    let currentAvailableCgb1 = 0;
    let currentAvailableCgb2 = 0;
    let currentAvailableRoinet1 = 0; // Tracks live Roinet(Parsu) for validation
    let currentAvailableRoinet2 = 0; // Tracks live Roinet(Dalai) for validation
    let currentAvailableAirtel1 = 0; // Tracks live Airtel(Parsu) for validation
    let currentAvailableAirtel2 = 0; // Tracks live Airtel(Dalai) for validation
    let currentAvailableSpiceMoney = 0; // Tracks live Spice Money for validation

    // Initialize date picker
    let previousViewDateVal = currentSelectedDate;
    if (txnViewDate) {
        txnViewDate.value = currentSelectedDate;
        txnViewDate.addEventListener('change', (e) => {
                        if (!window._isConfirmedDateSwitch && window.hasUnsavedData && window.hasUnsavedData()) {
                const pendingTargetValue = e.target.value;
                e.target.value = previousViewDateVal; // rollback immediately
                window.Swal.fire({
                    title: 'Unsaved Data',
                    text: 'You have unsaved transaction data. Continue changing date?',
                    icon: 'warning',
                    showCancelButton: true,
                    confirmButtonColor: '#e11d48',
                    cancelButtonColor: '#64748b',
                    confirmButtonText: 'Yes, change date'
                }).then((result) => {
                    if (result.isConfirmed) {
                        window._isConfirmedDateSwitch = true;
                        e.target.value = pendingTargetValue;
                        e.target.dispatchEvent(new Event('change'));
                    }
                });
                return;
            }
            window._isConfirmedDateSwitch = false;
            previousViewDateVal = e.target.value;
            loadTransactions(e.target.value);
        });
    }

    const showDeleteModal = (id) => {
        deletingTxnId = id;
        deleteModal.classList.remove('hidden');
        setTimeout(() => document.getElementById('delete-modal-content').classList.remove('scale-95'), 10);
    };

    const hideDeleteModal = () => {
        document.getElementById('delete-modal-content').classList.add('scale-95');
        setTimeout(() => deleteModal.classList.add('hidden'), 200);
        deletingTxnId = null;
    };

    const showTxnToast = (message, title = 'SUCCESS', isError = false) => {
        let container = document.getElementById('txn-toast-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'txn-toast-container';
            container.className = 'fixed top-6 right-6 z-[9999] flex flex-col gap-2.5 pointer-events-none max-w-sm w-full px-4 sm:px-0';
            document.body.appendChild(container);
        }
        const toast = document.createElement('div');
        toast.className = `pointer-events-auto flex items-center gap-3.5 px-4.5 py-4 ${isError ? 'bg-rose-600/95 dark:bg-rose-500/95' : 'bg-emerald-600/95 dark:bg-emerald-500/95'} backdrop-blur-xl text-white rounded-2xl shadow-2xl border border-white/20 transform translate-x-full opacity-0 transition-all duration-300 ease-out`;
        toast.innerHTML = `
            <span class="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center shrink-0 shadow-inner">
                <span class="material-symbols-outlined text-xl font-bold">${isError ? 'error' : 'check_circle'}</span>
            </span>
            <div class="flex flex-col leading-tight">
                <span class="text-[10px] font-black uppercase tracking-widest text-white/80">${title}</span>
                <span class="text-sm font-bold text-white mt-0.5">${message}</span>
            </div>
        `;
        container.appendChild(toast);
        requestAnimationFrame(() => toast.classList.remove('translate-x-full', 'opacity-0'));
        setTimeout(() => {
            toast.classList.add('translate-x-full', 'opacity-0');
            setTimeout(() => toast.remove(), 350);
        }, 4000);
    };

    if (cancelDeleteBtn) cancelDeleteBtn.onclick = hideDeleteModal;
    if (confirmDeleteBtn) {
        confirmDeleteBtn.onclick = async () => {
            if (!deletingTxnId) return;
            const targetTxnId = deletingTxnId;

            // 1. Immediately find the target txn data from in-memory cache
            const targetData = (window.allTxnsForDate || allTxnsForDate || []).find(d => String(d.id) === String(targetTxnId));

            // 2. Hide delete modal instantly (zero waiting for network)
            hideDeleteModal();

            // 3. Optimistic UI: smoothly fade and remove the row immediately from the table
            const targetRow = document.querySelector(`tr[data-id="${targetTxnId}"]`);
            if (targetRow) {
                targetRow.style.transition = 'all 0.25s cubic-bezier(0.4, 0, 0.2, 1)';
                targetRow.style.opacity = '0';
                targetRow.style.transform = 'translateX(-20px) scale(0.98)';
                setTimeout(() => {
                    if (targetRow.parentNode) targetRow.remove();
                }, 250);
            }

            // 4. Optimistically update in-memory lists
            if (window.allTxnsForDate) {
                window.allTxnsForDate = window.allTxnsForDate.filter(d => String(d.id) !== String(targetTxnId));
            }
            if (allTxnsForDate) {
                allTxnsForDate = allTxnsForDate.filter(d => String(d.id) !== String(targetTxnId));
            }

            // 5. Show toast notification immediately
            showTxnToast('Transaction deleted successfully', 'SUCCESS');

            // 6. Fast background execution: direct deleteDoc + selective sync (never download entire collections)
            (async () => {
                try {
                    let txnData = targetData;
                    if (!txnData) {
                        try {
                            const singleSnap = await getDoc(doc(db, 'daily_transactions', targetTxnId));
                            if (singleSnap && typeof singleSnap.data === 'function') {
                                txnData = singleSnap.data();
                            }
                        } catch(e) {
                            console.warn('[DailyTxn] Could not fetch single doc prior to delete:', e);
                        }
                    }

                    // Delete the transaction doc in Firestore
                    const deletePromise = deleteDoc(doc(db, 'daily_transactions', targetTxnId));
                    const parallelTasks = [deletePromise];

                    if (txnData) {
                        const origPendingId = txnData.originalPendingId || txnData.pendingRefId;
                        if (txnData.type === 'PENDING_REMOVE' && origPendingId) {
                            parallelTasks.push(
                                updateDoc(doc(db, 'daily_transactions', origPendingId), {
                                    resolved: false,
                                    resolvedDate: null,
                                    resolvedAccount: null,
                                    resolutionType: null,
                                    resolutionRemarks: null
                                }).catch(e => console.warn('[DailyTxn] Failed to revert original pending doc:', e))
                            );
                        }
                        if (['CREDIT_GIVEN', 'CREDIT_RECEIVED'].includes(txnData.type)) {
                            parallelTasks.push(syncCreditFromDailyTxn(txnData, targetTxnId, true).catch(console.warn));
                        }
                        if (txnData.type === 'CASH_WITHDRAWAL') {
                            parallelTasks.push(syncBankWithdrawalFromDailyTxn(txnData, targetTxnId, true).catch(console.warn));
                        }
                        if (txnData.type === 'OPEN_ACCOUNT') {
                            parallelTasks.push(syncAccountFromDailyTxn(txnData, targetTxnId, true).catch(console.warn));
                        }
                        if (['EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'].includes(txnData.type)) {
                            if (['EMI_COLLECTION', 'INTEREST_INCOME'].includes(txnData.type) && txnData.emiPaymentId) {
                                const sibIds = [`emi_${txnData.emiPaymentId}`, `emi_int_${txnData.emiPaymentId}`].filter(id => id !== targetTxnId);
                                sibIds.forEach(sibId => {
                                    if (window.allTxnsForDate) window.allTxnsForDate = window.allTxnsForDate.filter(d => String(d.id) !== sibId);
                                    if (allTxnsForDate) allTxnsForDate = allTxnsForDate.filter(d => String(d.id) !== sibId);
                                    document.querySelector(`tr[data-id="${sibId}"]`)?.remove();
                                });
                            }
                            parallelTasks.push(
                                import('./emi-db.js?v=196')
                                    .then(m => m.syncEmiFromDailyTxn(txnData, targetTxnId, 'DELETE'))
                                    .catch(e => {
                                        console.error('[DailyTxn] EMI delete sync failed:', e);
                                        showTxnToast('EMI sync warning: ' + (e.message || 'Check Manage EMI'), 'ERROR', true);
                                    })
                            );
                        }
                    } else {
                        // Fallback only if type was completely unknown
                        parallelTasks.push(syncCreditFromDailyTxn(null, targetTxnId, true).catch(console.warn));
                        parallelTasks.push(syncBankWithdrawalFromDailyTxn(null, targetTxnId, true).catch(console.warn));
                        parallelTasks.push(syncAccountFromDailyTxn(null, targetTxnId, true).catch(console.warn));
                    }

                    await Promise.allSettled(parallelTasks);
                    console.log('[DailyTxn] Async background delete completed for:', targetTxnId);
                } catch(err) {
                    console.error('[DailyTxn] Error deleting transaction from server:', err);
                    showTxnToast('Failed to delete transaction. Re-syncing...', 'ERROR', true);
                    if (typeof loadTransactions === 'function' && currentSelectedDate) {
                        loadTransactions(currentSelectedDate);
                    }
                }
            })();
        };
    }

    const resetFormState = () => {
        editingTxnId = null;
        editingTxnTimestamp = null;
        form.reset();
        if (txnType) {
            txnType.disabled = false;
            txnType.querySelectorAll('option[data-emi-type="true"]').forEach(opt => {
                opt.classList.add('hidden');
                opt.disabled = true;
            });
        }
        if (txnAmount) {
            txnAmount.readOnly = false;
            txnAmount.classList.remove('opacity-75', 'cursor-not-allowed');
            txnAmount.title = '';
        }
        if (txnDepositBy) {
            Array.from(txnDepositBy.options).forEach(opt => { opt.style.display = ''; });
        }
        if (txnOriginalPendingId) txnOriginalPendingId.value = '';
        if (txnPendingSelect) txnPendingSelect.value = '';
        if (pendingSelectContainer) pendingSelectContainer.classList.add('hidden');
        if (txnPendingCustomerSelect) {
            txnPendingCustomerSelect.value = '';
            txnPendingCustomerSelect.classList.add('hidden');
        }
        if (txnCreditCustomerSelect) {
            txnCreditCustomerSelect.value = '';
            txnCreditCustomerSelect.classList.add('hidden');
        }
        if (txnAddress) txnAddress.value = '';
        if (txnVillageId) txnVillageId.value = '';
        if (customVillageSearch) {
            customVillageSearch.value = '';
            customVillageSearch.disabled = false;
        }
        if (customVillageDropdown) customVillageDropdown.classList.add('hidden');
        if (editDateContainer) editDateContainer.classList.add('hidden');
        if (editTimeContainer) editTimeContainer.classList.add('hidden');
        txnType.value = 'AEPS';
        txnProvider.value = '';
        if (txnExpenseType) txnExpenseType.value = '';
        if (txnRemark) txnRemark.value = '';
        txnRemaining.value = '';
        txnBank.value = '';
        if (window.updateTxnBankInputLogo) window.updateTxnBankInputLogo();
        const txnBankSelect = document.getElementById('txn-bank-select');
        if (txnBankSelect) {
            txnBankSelect.value = '';
            txnBankSelect.required = false;
        }
        const customSearch = document.getElementById('custom-bank-search');
        if (customSearch) customSearch.value = '';
        const customContainer = document.getElementById('custom-bank-select-container');
        if (customContainer) customContainer.classList.add('hidden');
        if (txnChargesType) txnChargesType.value = 'Cash';
        if (amountLabel) amountLabel.innerText = 'Amount';
        if (remainingContainer) remainingContainer.classList.add('hidden');
        if (bankContainer) bankContainer.classList.add('hidden');
        if (txnMethod) txnMethod.value = 'ATM';
        if (methodContainer) methodContainer.classList.add('hidden');
        if (remarkFieldContainer) remarkFieldContainer.classList.add('hidden');
        if (txnLoanCompany) txnLoanCompany.value = '';
        if (loanCompanyFieldContainer) loanCompanyFieldContainer.classList.add('hidden');
        if (txnReceivedIn) txnReceivedIn.value = '';
        if (receivedInContainer) receivedInContainer.classList.add('hidden');
        if (txnReason) txnReason.value = '';
        if (reasonFieldContainer) reasonFieldContainer.classList.add('hidden');
        const cspProviderEl = document.getElementById('txn-csp-provider');
        if (cspProviderEl) cspProviderEl.value = '';
        const cspSubContainerEl = document.getElementById('csp-subscription-provider-container');
        if (cspSubContainerEl) cspSubContainerEl.classList.add('hidden');
        const chargesLabel = document.getElementById('charges-account-label');
        if (chargesLabel) chargesLabel.innerText = 'Charges Account';
        const submitBtn = form.querySelector('button[type="submit"]');
                const accNum = document.getElementById('txn-acc-number'); if (accNum) accNum.value = '';
        const accMob = document.getElementById('txn-acc-mobile'); if (accMob) accMob.value = '';
        const accDob = document.getElementById('txn-acc-dob'); if (accDob) accDob.value = '';
        const accTyp = document.getElementById('txn-acc-type'); if (accTyp) accTyp.value = 'Savings';
        const accNom = document.getElementById('txn-acc-nominee'); if (accNom) accNom.value = '';
        const accRef = document.getElementById('txn-acc-ref'); if (accRef) accRef.value = '';
        if (submitBtn) {
            submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
            submitBtn.classList.remove('bg-amber-500');
            submitBtn.classList.add('bg-primary');
        }
        updateConditionalField();
        if (typeof applyDailyTxnAddEntryLock === 'function') {
            applyDailyTxnAddEntryLock(currentSelectedDate);
        }
        if (txnType && !txnType.disabled) txnType.focus();
    };

    console.log('DailyTxn elements found, attaching listeners...');

    const updateConditionalField = () => {
        if (!txnType || !conditionalContainer) return;

        const chargesOnlyTypes = ['PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION', 'CSP_COMMISSION', 'OTHER_INCOME'];
        const simplifiedTypes = ['JIO_TOPUP', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'SETTLEMENT', 'LOAN_REPAYMENT'];
        const amountOnlyTypes = ['JIO_RECHARGE', 'GOLD_SIP', 'DAMAGED_CURRENCY', 'ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'];
        const noteAndAmountTypes = [];
        const creditTypes = ['CREDIT_GIVEN', 'CREDIT_RECEIVED', 'CUST_MONEY_IN', 'CUST_MONEY_OUT', 'DAILY_EXPENSE', 'CSP_SUBSCRIPTION'];
        const isDamagedRecovery = txnType.value === 'DAMAGED_RECOVERY';
        const isCashMovement = ['CASH_WITHDRAWAL', 'CASH_DEPOSIT'].includes(txnType.value);
        const isChargesOnly = chargesOnlyTypes.includes(txnType.value);
        const isSimplified = simplifiedTypes.includes(txnType.value);
        const isAmountOnly = amountOnlyTypes.includes(txnType.value);
        const isNoteAndAmount = noteAndAmountTypes.includes(txnType.value);
        const isCredit = creditTypes.includes(txnType.value);
        const isCapital = ['ADD_CAPITAL', 'SHARE_WITHDRAWN'].includes(txnType.value);
        const isPending = ['PENDING_ADD', 'PENDING_REMOVE'].includes(txnType.value);
        const isEmiLinked = ['EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'].includes(txnType.value);
        const isLoanRepayment = txnType.value === 'LOAN_REPAYMENT';

        // Disable/Enable fields
        const lockEmiAmt = ['EMI_COLLECTION', 'INTEREST_INCOME', 'EMI_REVERSAL'].includes(txnType.value);
        txnAmount.disabled = isChargesOnly;
        txnAmount.readOnly = lockEmiAmt;
        txnAmount.classList.toggle('opacity-75', lockEmiAmt);
        txnAmount.classList.toggle('cursor-not-allowed', lockEmiAmt);
        txnAmount.title = lockEmiAmt ? 'EMI principal/interest split is managed in Manage EMI; edit Cash/Online, Date & Note here.' : '';
        txnNote.disabled = (isChargesOnly && txnType.value !== 'OTHER_INCOME') || (isSimplified && !isLoanRepayment) || isAmountOnly || isDamagedRecovery || isCashMovement;
        txnAddress.disabled = isChargesOnly || (isSimplified && !isLoanRepayment) || isAmountOnly || isNoteAndAmount || isCredit || isDamagedRecovery || isCapital || isPending || isCashMovement || isEmiLinked;
        if (customVillageSearch) customVillageSearch.disabled = Boolean(txnAddress.disabled);
        txnConditional.disabled = isChargesOnly || isSimplified || isAmountOnly || isCredit || isDamagedRecovery || isCapital || isPending || isCashMovement || isEmiLinked;
        if (txnLoanCompany) txnLoanCompany.disabled = !isLoanRepayment;

        // Reset Labels
        if (chargesModeContainer) {
            const label = chargesModeContainer.querySelector('label');
            if (label) label.innerText = isDamagedRecovery ? 'CONVERTED TO' : 'CHARGES MODE';
        }

        if (pendingSelectContainer) {
            if (txnType.value === 'PENDING_REMOVE') {
                pendingSelectContainer.classList.remove('hidden');
                populateActivePendingDropdown();
            } else {
                pendingSelectContainer.classList.add('hidden');
            }
        }
        if (txnPendingCustomerSelect && txnType.value !== 'PENDING_ADD') {
            txnPendingCustomerSelect.value = '';
            txnPendingCustomerSelect.classList.add('hidden');
            if (txnNote && txnType.value !== 'CREDIT_GIVEN') txnNote.classList.remove('hidden');
        }
        if (isChargesOnly || isSimplified || isAmountOnly || isNoteAndAmount || isCredit || isDamagedRecovery || isCapital || isPending || isCashMovement || isEmiLinked) {
            conditionalContainer.classList.add('hidden');
            if (amountFieldContainer) {
                if (isSimplified || isAmountOnly || isNoteAndAmount || isCredit || isDamagedRecovery || isCapital || isPending || isCashMovement || isEmiLinked) amountFieldContainer.classList.remove('hidden');
                else amountFieldContainer.classList.add('hidden');
            }
            if (noteFieldContainer) {
                if ((isNoteAndAmount || isCredit || txnType.value === 'OTHER_INCOME' || isPending || isEmiLinked || isLoanRepayment) && !isDamagedRecovery && !isCashMovement && txnType.value !== 'CSP_SUBSCRIPTION') {
                    noteFieldContainer.classList.remove('hidden');
                    const label = noteFieldContainer.querySelector('label');

                    if (txnType.value === 'DAILY_EXPENSE') {
                        if (label) label.innerText = 'Expense Type';
                        if (txnNote) txnNote.classList.add('hidden');
                        if (txnExpenseType) {
                            txnExpenseType.classList.remove('hidden');
                            txnExpenseType.disabled = false;
                        }
                    } else if (txnType.value === 'OTHER_INCOME') {
                        if (label) label.innerText = 'Income Type';
                        if (txnNote) {
                            txnNote.classList.remove('hidden');
                            txnNote.placeholder = 'e.g. Commission, Bonus...';
                        }
                        if (txnExpenseType) {
                            txnExpenseType.classList.add('hidden');
                            txnExpenseType.disabled = false;
                        }
                    } else {
                        if (label) {
                            if (txnType.value === 'PENDING_REMOVE' || txnType.value === 'PENDING_ADD' || txnType.value === 'CREDIT_GIVEN') label.innerText = 'Customer Name *';
                            else label.innerText = 'Customer Name';
                        }
                        if (txnType.value === 'PENDING_ADD' && txnPendingCustomerSelect) {
                            populatePendingAddCustomerDropdown();
                            txnPendingCustomerSelect.classList.remove('hidden');
                            if (txnNote) {
                                txnNote.removeAttribute('list');
                                if (txnPendingCustomerSelect.value === '__NEW__') {
                                    txnNote.classList.remove('hidden');
                                    txnNote.placeholder = 'Enter new customer name...';
                                } else {
                                    if (txnPendingCustomerSelect.value) {
                                        txnNote.value = txnPendingCustomerSelect.value;
                                    }
                                    txnNote.classList.add('hidden');
                                }
                            }
                        } else if (txnType.value === 'CREDIT_GIVEN' && txnCreditCustomerSelect) {
                            populateCreditCustomerDropdown();
                            txnCreditCustomerSelect.classList.remove('hidden');
                            if (txnNote) {
                                txnNote.removeAttribute('list');
                                if (txnCreditCustomerSelect.value === '__NEW__') {
                                    txnNote.classList.remove('hidden');
                                    txnNote.placeholder = 'Enter new customer name...';
                                } else {
                                    if (txnCreditCustomerSelect.value) {
                                        txnNote.value = txnCreditCustomerSelect.value;
                                    }
                                    txnNote.classList.add('hidden');
                                }
                            }
                        } else if (txnNote) {
                            txnNote.classList.remove('hidden');
                            if (txnType.value === 'PENDING_REMOVE') txnNote.placeholder = 'Select from dropdown above or enter name...';
                            else if (txnType.value === 'PENDING_ADD') txnNote.placeholder = 'Enter customer name...';
                            else txnNote.placeholder = 'Enter Name...';
                            if (['CREDIT_RECEIVED', 'CUST_MONEY_IN', 'CUST_MONEY_OUT'].includes(txnType.value)) {
                                txnNote.setAttribute('list', 'customer-list');
                                if (typeof populateCustomerSuggestions === 'function') {
                                    populateCustomerSuggestions();
                                }
                            } else {
                                txnNote.removeAttribute('list');
                            }
                        }
                        if (txnExpenseType) {
                            txnExpenseType.classList.add('hidden');
                            txnExpenseType.disabled = false;
                        }
                    }
                }
                else noteFieldContainer.classList.add('hidden');
            }
            if (remarkFieldContainer) {
                if (['CREDIT_GIVEN', 'CREDIT_RECEIVED', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT', 'DAILY_EXPENSE', 'CSP_SUBSCRIPTION', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'].includes(txnType.value)) {
                    remarkFieldContainer.classList.remove('hidden');
                    const label = remarkFieldContainer.querySelector('label');
                    if (txnType.value === 'DAILY_EXPENSE' || txnType.value === 'CSP_SUBSCRIPTION') {
                        if (label) label.innerText = 'Description';
                        if (txnRemark) txnRemark.placeholder = 'Enter description...';
                    } else {
                        if (label) label.innerText = 'Note / Remark';
                        if (txnRemark) txnRemark.placeholder = 'Enter remark...';
                    }
                } else {
                    remarkFieldContainer.classList.add('hidden');
                    if (txnRemark) txnRemark.value = '';
                }
            }
            if (addressFieldContainer) {
                if (isLoanRepayment) addressFieldContainer.classList.remove('hidden');
                else addressFieldContainer.classList.add('hidden');
            }
            if (loanCompanyFieldContainer) {
                if (isLoanRepayment) loanCompanyFieldContainer.classList.remove('hidden');
                else loanCompanyFieldContainer.classList.add('hidden');
            }

            // Charges Field Visibility
            if (chargesFieldContainer) {
                if (txnType.value === 'MOBILE_RECHARGE') {
                    chargesFieldContainer.classList.add('hidden');
                    if (txnCharges) txnCharges.value = '0';
                    if (chargesModeContainer) {
                        chargesModeContainer.classList.remove('hidden');
                        const label = chargesModeContainer.querySelector('label');
                        if (label) label.innerText = 'CUST PAID IN';
                    }
                } else if (isAmountOnly || isNoteAndAmount || isCredit || isDamagedRecovery || isCapital || isPending || isCashMovement || isEmiLinked) {
                    chargesFieldContainer.classList.add('hidden');
                    if (chargesModeContainer) {
                        chargesModeContainer.classList.add('hidden');
                    }
                } else if (['JIO_TOPUP', 'CSP_COMMISSION', 'SETTLEMENT'].includes(txnType.value)) {
                    chargesFieldContainer.classList.remove('hidden');
                    if (chargesModeContainer) chargesModeContainer.classList.add('hidden');
                } else {
                    chargesFieldContainer.classList.remove('hidden');
                    if (chargesModeContainer) {
                        chargesModeContainer.classList.remove('hidden');
                        const label = chargesModeContainer.querySelector('label');
                        if (label) label.innerText = isDamagedRecovery ? 'CONVERTED TO' : (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'JIO_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(txnType.value) ? 'CUST PAID IN' : 'CHARGES MODE');
                    }
                }
            }

            if (providerChargeContainer) {
                if (txnType.value === 'AADHAAR_PAY') {
                    providerChargeContainer.classList.remove('hidden');
                } else {
                    providerChargeContainer.classList.add('hidden');
                    if (txnProviderCharge) txnProviderCharge.value = '';
                }
            }

            if (isChargesOnly) txnAmount.value = '';
            if (isAmountOnly || isNoteAndAmount || isCredit || isDamagedRecovery || isCapital || isPending || isCashMovement) txnCharges.value = '';
            if (!isNoteAndAmount && !isCredit && txnType.value !== 'OTHER_INCOME' && !isDamagedRecovery && !isPending && !isEmiLinked && !isLoanRepayment) txnNote.value = '';
            if (!isLoanRepayment) {
                txnAddress.value = '';
                if (txnVillageId) txnVillageId.value = '';
                if (customVillageSearch) customVillageSearch.value = '';
            }
            if (!isLoanRepayment && txnLoanCompany) txnLoanCompany.value = '';
            txnConditional.value = '';
        } else {
            if (amountFieldContainer) amountFieldContainer.classList.remove('hidden');
            if (txnType.value === 'PAN_CARD') {
                if (!editingTxnId && (!txnAmount.value || parseFloat(txnAmount.value) === 0 || txnAmount.value === '107')) {
                    txnAmount.value = '107';
                }
            }
            if (noteFieldContainer) {
                noteFieldContainer.classList.remove('hidden');
                const label = noteFieldContainer.querySelector('label');
                if (txnType.value === 'ONLINE_WORK') {
                    if (label) label.innerText = 'Work Name';
                    if (txnNote) {
                        txnNote.classList.remove('hidden');
                        txnNote.placeholder = 'e.g. Pan Card, Voter ID...';
                    }
                    if (txnExpenseType) txnExpenseType.classList.add('hidden');
                } else if (txnType.value === 'ELECTRICITY_BILL') {
                    if (label) label.innerText = 'Customer Name';
                    if (txnNote) {
                        txnNote.classList.remove('hidden');
                        txnNote.placeholder = 'Enter Consumer No/Name...';
                    }
                    if (txnExpenseType) txnExpenseType.classList.add('hidden');
                } else {
                    if (label) label.innerText = 'Customer Name';
                    if (txnNote) {
                        txnNote.classList.remove('hidden');
                        txnNote.placeholder = 'Enter Name...';
                    }
                    if (txnExpenseType) txnExpenseType.classList.add('hidden');
                }
            }
            if (remarkFieldContainer) {
                remarkFieldContainer.classList.add('hidden');
                if (txnRemark) txnRemark.value = '';
            }
            if (addressFieldContainer) {
                if (['ONLINE_WORK', 'ELECTRICITY_BILL', 'PAN_CARD'].includes(txnType.value)) {
                    addressFieldContainer.classList.add('hidden');
                    if (txnAddress) txnAddress.value = '';
                    if (txnVillageId) txnVillageId.value = '';
                    if (customVillageSearch) customVillageSearch.value = '';
                } else {
                    addressFieldContainer.classList.remove('hidden');
                }
            }
            if (loanCompanyFieldContainer) {
                loanCompanyFieldContainer.classList.add('hidden');
                if (txnLoanCompany) txnLoanCompany.value = '';
            }
            if (chargesFieldContainer) {
                if (['FREE_DEPOSIT', 'FREE_WITHDRAWAL'].includes(txnType.value)) {
                    chargesFieldContainer.classList.add('hidden');
                    if (typeof txnCharges !== 'undefined' && txnCharges) txnCharges.value = '';
                } else {
                    chargesFieldContainer.classList.remove('hidden');
                }
            }
            if (providerChargeContainer) {
                if (txnType.value === 'AADHAAR_PAY') {
                    providerChargeContainer.classList.remove('hidden');
                } else {
                    providerChargeContainer.classList.add('hidden');
                    if (txnProviderCharge) txnProviderCharge.value = '';
                }
            }
            if (chargesModeContainer) {
                if (['FREE_DEPOSIT', 'FREE_WITHDRAWAL'].includes(txnType.value)) {
                    chargesModeContainer.classList.add('hidden');
                } else {
                    chargesModeContainer.classList.remove('hidden');
                    const label = chargesModeContainer.querySelector('label');
                    if (label) label.innerText = (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'JIO_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(txnType.value)) ? 'CUST PAID IN' : 'CHARGES MODE';
                }
            }



            if (txnType.value === 'AEPS' || txnType.value === 'AADHAAR_PAY') {
                conditionalContainer.classList.remove('hidden');
                conditionalLabel.innerText = 'Aadhar (Last 4 Digits)';
                txnConditional.placeholder = 'Last 4 digits...';
            } else if (txnType.value === 'MATM') {
                conditionalContainer.classList.remove('hidden');
                conditionalLabel.innerText = 'Debit Card (Last 4)';
                txnConditional.placeholder = 'Last 4 digits...';
            } else if (['DEPOSIT', 'WITHDRAWAL', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'QR_WITHDRAWAL'].includes(txnType.value)) {
                conditionalContainer.classList.remove('hidden');
                conditionalLabel.innerText = 'Acc/Phone (Last 4)';
                txnConditional.placeholder = 'Last 4 digits...';
            } else if (txnType.value === 'AADHAAR_DEPOSIT') {
                conditionalContainer.classList.remove('hidden');
                conditionalLabel.innerText = 'Aadhar (Last 4 Digits)';
                txnConditional.placeholder = 'Last 4 digits...';
            } else if (txnType.value === 'OPEN_ACCOUNT') {
                conditionalContainer.classList.remove('hidden');
                conditionalLabel.innerText = 'Aadhar Number';
                txnConditional.maxLength = 12;
                txnConditional.placeholder = '12-digit Aadhar...';
            } else {
                conditionalContainer.classList.add('hidden');
            }
        }

        if (quantityFieldContainer && quantityLabel && txnQuantity) {
            if (['PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(txnType.value)) {
                quantityFieldContainer.classList.remove('hidden');
                if (txnType.value === 'PASSPORT') {
                    quantityLabel.innerText = 'PIECES / QUANTITY';
                    txnQuantity.placeholder = 'No. of pieces...';
                } else if (txnType.value === 'LAMINATION') {
                    quantityLabel.innerText = 'QUANTITY';
                    txnQuantity.placeholder = 'Quantity...';
                } else {
                    quantityLabel.innerText = 'PAGES / QUANTITY';
                    txnQuantity.placeholder = 'No. of pages...';
                }
            } else {
                quantityFieldContainer.classList.add('hidden');
                txnQuantity.value = '';
            }
        }

        if (laminationSizeContainer && txnLaminationSize) {
            if (txnType.value === 'LAMINATION') {
                laminationSizeContainer.classList.remove('hidden');
            } else {
                laminationSizeContainer.classList.add('hidden');
                txnLaminationSize.value = 'ID Card';
            }
        }


        const accNumberContainer = document.getElementById('acc-number-container');
        const accMobileContainer = document.getElementById('acc-mobile-container');
        const accDobContainer = document.getElementById('acc-dob-container');
        const accTypeContainer = document.getElementById('acc-type-container');
        const accNomineeContainer = document.getElementById('acc-nominee-container');
        const accRefContainer = document.getElementById('acc-ref-container');
        const isOpenAccount = txnType.value === 'OPEN_ACCOUNT';

        if (isOpenAccount) {
            if (accNumberContainer) accNumberContainer.classList.remove('hidden');
            if (accMobileContainer) accMobileContainer.classList.remove('hidden');
            if (accDobContainer) accDobContainer.classList.remove('hidden');
            if (accTypeContainer) accTypeContainer.classList.remove('hidden');
            if (accNomineeContainer) accNomineeContainer.classList.remove('hidden');
            if (accRefContainer) accRefContainer.classList.remove('hidden');
            if (noteFieldContainer) {
                noteFieldContainer.classList.remove('hidden');
                const label = noteFieldContainer.querySelector('label');
                if (label) label.innerText = 'Account Holder Name';
                if (txnNote) txnNote.placeholder = 'Enter holder name...';
            }
            if (addressFieldContainer) addressFieldContainer.classList.remove('hidden');
        } else {
            if (accNumberContainer) accNumberContainer.classList.add('hidden');
            if (accMobileContainer) accMobileContainer.classList.add('hidden');
            if (accDobContainer) accDobContainer.classList.add('hidden');
            if (accTypeContainer) accTypeContainer.classList.add('hidden');
            if (accNomineeContainer) accNomineeContainer.classList.add('hidden');
            if (accRefContainer) accRefContainer.classList.add('hidden');
            if (txnConditional && txnType.value !== 'OPEN_ACCOUNT') {
                txnConditional.maxLength = 4;
            }
            if (noteFieldContainer) {
                const label = noteFieldContainer.querySelector('label');
                if (label && label.innerText === 'Account Holder Name') {
                    label.innerText = 'Customer Name';
                    if (txnNote) txnNote.placeholder = 'Enter Name...';
                }
            }
        }

        // Set Default Charges Mode based on Type ONLY when txnType actually changes
        window._lastTxnType = window._lastTxnType || '';
        if (txnType.value !== window._lastTxnType) {
            if (['JIO_TOPUP', 'CSP_COMMISSION'].includes(txnType.value)) {
                if (txnChargesType) txnChargesType.value = 'Online';
            } else if (!editingTxnId && txnChargesType) {
                // Default to Cash for others if creating new
                txnChargesType.value = 'Cash';
            }
            window._lastTxnType = txnType.value;
        }

        // Service Provider & Remaining Amount Visibility
        const providerTypes = ['AEPS', 'MATM', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'JIO_RECHARGE', 'JIO_TOPUP', 'ELECTRICITY_BILL', 'PAN_CARD', 'CUST_MONEY_IN', 'CUST_MONEY_OUT', 'DAILY_EXPENSE', 'SETTLEMENT', 'ONLINE_WORK', 'DAMAGED_RECOVERY', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'CSP_COMMISSION', 'ONLINE_EXCHANGE', 'AADHAAR_PAY', 'LOAN_REPAYMENT', 'CSP_WALLET_LOAD', 'OPEN_ACCOUNT', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'];
        const remainingTypes = ['AEPS', 'MATM', 'AADHAAR_PAY'];

        const providerLabel = document.querySelector('#provider-field-container label');
        const providerFirstOpt = txnProvider ? txnProvider.querySelector('option[value=""]') : null;

        if (providerTypes.includes(txnType.value)) {
            providerContainer.classList.remove('hidden');
            if (['FREE_DEPOSIT', 'FREE_WITHDRAWAL'].includes(txnType.value)) {
                if (providerLabel) providerLabel.innerText = 'Service Provider';
                if (providerFirstOpt) providerFirstOpt.innerText = '-- Select Provider --';
                if (amountLabel) amountLabel.innerText = 'Amount';
            } else if (txnType.value === 'ONLINE_EXCHANGE') {
                if (providerLabel) providerLabel.innerText = 'Source Account';
                if (providerFirstOpt) providerFirstOpt.innerText = '-- Select Source --';
                if (amountLabel) amountLabel.innerText = 'Amount';
            } else if (txnType.value === 'CSP_WALLET_LOAD') {
                if (providerLabel) providerLabel.innerText = 'Debited Account';
                if (providerFirstOpt) providerFirstOpt.innerText = '-- Select Account --';
                if (amountLabel) amountLabel.innerText = 'Load Amount';
            } else if (isCredit || isEmiLinked || ['JIO_RECHARGE', 'JIO_TOPUP', 'ONLINE_WORK', 'DAMAGED_RECOVERY', 'ADD_CAPITAL', 'SHARE_WITHDRAWN'].includes(txnType.value)) {
                if (providerLabel) providerLabel.innerText = txnType.value === 'DAILY_EXPENSE' ? 'Exp Mode' : (['ADD_CAPITAL', 'SHARE_WITHDRAWN'].includes(txnType.value) ? 'Amount Mode' : (txnType.value === 'DAMAGED_RECOVERY' ? 'Recovered To' : 'Pay Mode'));
                if (providerFirstOpt) providerFirstOpt.innerText = txnType.value === 'DAILY_EXPENSE' ? '-- Select Exp Mode --' : (['ADD_CAPITAL', 'SHARE_WITHDRAWN'].includes(txnType.value) ? '-- Select Mode --' : (txnType.value === 'DAMAGED_RECOVERY' ? '-- Select Option --' : '-- Select Pay Mode --'));
                if (amountLabel) amountLabel.innerText = txnType.value === 'ONLINE_WORK' ? 'Txn Amount' : (['JIO_RECHARGE', 'JIO_TOPUP'].includes(txnType.value) ? 'Recharge Amount' : 'Amount');
            } else if (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(txnType.value)) {
                if (providerLabel) providerLabel.innerText = 'Service Provider';
                if (providerFirstOpt) providerFirstOpt.innerText = '-- Select Provider --';
                if (amountLabel) amountLabel.innerText = txnType.value === 'ELECTRICITY_BILL' ? 'Bill Amount' : (txnType.value === 'PAN_CARD' ? 'Pan Fee' : (txnType.value === 'LOAN_REPAYMENT' ? 'Repayment Amount' : 'Recharge Amount'));
            } else {
                if (providerLabel) providerLabel.innerText = 'Service Provider';
                if (providerFirstOpt) providerFirstOpt.innerText = '-- Select Provider --';
                if (amountLabel) amountLabel.innerText = 'Txn Amount';
            }
        } else {
            providerContainer.classList.add('hidden');
            txnProvider.value = '';
            if (amountLabel) {
                if (txnType.value === 'PENDING_REMOVE') amountLabel.innerText = 'Pending Cleared Amount';
                else if (txnType.value === 'PENDING_ADD') amountLabel.innerText = 'Pending Added Amount';
                else amountLabel.innerText = 'Amount';
            }
        }

        if (['QR_WITHDRAWAL', 'ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'].includes(txnType.value)) {
            qrWalletContainer.classList.remove('hidden');
            const qrLabel = document.getElementById('qrwallet-label');
            if (qrLabel) {
                if (txnType.value === 'ONLINE_EXCHANGE') qrLabel.innerText = 'Destination Account';
                else if (txnType.value === 'CSP_WALLET_LOAD') qrLabel.innerText = 'Credited Wallet';
                else qrLabel.innerText = 'QR Wallet';
            }
        } else {
            qrWalletContainer.classList.add('hidden');
            if (txnQrWallet) txnQrWallet.value = '';
        }

        // Show/Hide CSP Subscription Provider Container
        const cspSubContainer = document.getElementById('csp-subscription-provider-container');
        const txnCspProvider = document.getElementById('txn-csp-provider');
        if (cspSubContainer) {
            if (txnType.value === 'CSP_SUBSCRIPTION') {
                cspSubContainer.classList.remove('hidden');
                // Hide the regular provider dropdown for CSP_SUBSCRIPTION (uses dedicated csp provider select)
                if (providerContainer) providerContainer.classList.add('hidden');
                if (txnProvider) txnProvider.value = '';
            } else {
                cspSubContainer.classList.add('hidden');
                if (txnCspProvider) txnCspProvider.value = '';
            }
        }

        if (reasonFieldContainer) {
            if (['FREE_DEPOSIT', 'FREE_WITHDRAWAL'].includes(txnType.value)) {
                reasonFieldContainer.classList.remove('hidden');
            } else {
                reasonFieldContainer.classList.add('hidden');
                if (txnReason) txnReason.value = '';
            }
        }

        // Deposit By / Received By field visibility (DEPOSIT, WITHDRAWAL & EMI Cash/Online)
        if (depositByContainer && txnDepositBy) {
            const isCustMoneyOnline = ['CUST_MONEY_IN', 'CUST_MONEY_OUT', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'JIO_TOPUP', 'DAILY_EXPENSE', 'CSP_SUBSCRIPTION', 'DAMAGED_RECOVERY', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'].includes(txnType.value) && txnProvider && txnProvider.value === 'Online';
            if (['ONLINE_WORK', 'DEPOSIT', 'WITHDRAWAL', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'SETTLEMENT', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT', 'PENDING_ADD', 'PENDING_REMOVE', 'GOLD_SIP'].includes(txnType.value) || isCustMoneyOnline) {
                depositByContainer.classList.remove('hidden');
                Array.from(txnDepositBy.options).forEach(opt => {
                    if (isEmiLinked && opt.value === 'Cash') opt.style.display = 'none';
                    else opt.style.display = '';
                });
                const depositByLabel = document.getElementById('depositby-label');
                if (depositByLabel) {
                    if (txnType.value === 'ONLINE_WORK') {
                        depositByLabel.innerText = 'Debited By';
                    } else if (['WITHDRAWAL', 'FREE_WITHDRAWAL', 'SETTLEMENT', 'CUST_MONEY_IN', 'CREDIT_RECEIVED', 'ADD_CAPITAL', 'PENDING_REMOVE', 'DAMAGED_RECOVERY', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE'].includes(txnType.value)) {
                        depositByLabel.innerText = 'Received In';
                    } else if (['CUST_MONEY_OUT', 'CREDIT_GIVEN', 'SHARE_WITHDRAWN', 'JIO_TOPUP', 'DAILY_EXPENSE', 'CSP_SUBSCRIPTION', 'CASH_WITHDRAWAL', 'PENDING_ADD', 'GOLD_SIP', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'].includes(txnType.value)) {
                        depositByLabel.innerText = 'Debited By';
                    } else if (txnType.value === 'CASH_DEPOSIT') {
                        depositByLabel.innerText = 'Credit By';
                    } else {
                        depositByLabel.innerText = 'Deposit By';
                    }
                }
                if (txnType.value === 'GOLD_SIP' && !editingTxnId) {
                    if (!txnAmount.value || txnAmount.value === '0') {
                        txnAmount.value = localStorage.getItem('gold_sip_amount') || '206';
                    }
                    if (txnDepositBy && !txnDepositBy.value) {
                        txnDepositBy.value = localStorage.getItem('gold_sip_account') || 'online(shop)';
                    }
                }
            } else {
                depositByContainer.classList.add('hidden');
                txnDepositBy.value = '';
            }
            depositByContainer.style.order = ''; // Reset order
        }

        // Received In field visibility (ONLINE_WORK and JIO_RECHARGE only, when pay mode is Online)
        if (receivedInContainer && txnReceivedIn) {
            if (['ONLINE_WORK', 'JIO_RECHARGE'].includes(txnType.value) && txnProvider && txnProvider.value === 'Online') {
                receivedInContainer.classList.remove('hidden');
            } else {
                receivedInContainer.classList.add('hidden');
                txnReceivedIn.value = '';
            }
            receivedInContainer.style.order = ''; // Reset order
        }
        
        if (chargesAccountContainer && txnChargesAccount) {
            const typesHidingChargesAccount = ['CSP_COMMISSION', 'JIO_TOPUP', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL'];
            if (txnChargesType && txnChargesType.value === 'Online' && !typesHidingChargesAccount.includes(txnType.value)) {
                chargesAccountContainer.classList.remove('hidden');
                chargesAccountContainer.style.order = txnType.value === 'ONLINE_WORK' ? '8' : '99';
                const chargesLabel = document.getElementById('charges-account-label');
                if (chargesLabel) {
                    chargesLabel.innerText = txnType.value === 'ONLINE_WORK' ? 'Received In' : 'Charges Account';
                }
            } else {
                chargesAccountContainer.classList.add('hidden');
                chargesAccountContainer.style.order = '';
                txnChargesAccount.value = '';
            }
        }

        // Service Provider Options Filtering
        if (txnProvider) {
            const aepsMatmProviders = ['Airtel(Parsu)', 'Airtel(Dalai)', 'Roinet(Parsu)', 'Roinet(Dalai)', 'SpiceMoney', 'Cgb Bc(Parsu)', 'Cgb Bc(Dalai)'];
            const depositWithdrawProviders = ['Phonepe', 'Phonepe Business', 'Googlepay', 'Gpay Business', 'Paytm', 'Paytm Business', 'BHIM Pay', 'Slice', 'Slice Business', 'Yono SBI'];
            const aadhaarDepositProviders = ['Airtel(Parsu)', 'Airtel(Dalai)', 'Roinet(Parsu)', 'Roinet(Dalai)', 'SpiceMoney', 'Cgb Bc(Parsu)', 'Cgb Bc(Dalai)'];

            const openAccountProviders = ['Airtel(Parsu)', 'Airtel(Dalai)', 'Cgb Bc(Parsu)', 'Cgb Bc(Dalai)'];
            const isAepsMatm = ['AEPS', 'MATM', 'SETTLEMENT', 'CSP_COMMISSION', 'AADHAAR_PAY'].includes(txnType.value);
            const isDepositWithdraw = ['DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL'].includes(txnType.value);
            const isAadhaarDeposit = txnType.value === 'AADHAAR_DEPOSIT';
            const isCredit = ['CREDIT_GIVEN', 'CREDIT_RECEIVED', 'CUST_MONEY_IN', 'CUST_MONEY_OUT', 'DAILY_EXPENSE', 'CSP_SUBSCRIPTION'].includes(txnType.value);
            const isCspComm = txnType.value === 'CSP_COMMISSION';

            Array.from(txnProvider.options).forEach(opt => {
                if (!opt.value) return; // Skip placeholder

                let show = true;
                if (txnType.value === 'FREE_DEPOSIT') {
                    show = depositWithdrawProviders.includes(opt.value);
                } else if (txnType.value === 'FREE_WITHDRAWAL') {
                    show = depositWithdrawProviders.includes(opt.value);
                } else if (['ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'].includes(txnType.value)) {
                    show = ['online(parsu)', 'online(shop)', 'online(dalai)'].includes(opt.value);
                } else if (txnType.value === 'OPEN_ACCOUNT') {
                    show = openAccountProviders.includes(opt.value);
                } else if (isAepsMatm) {
                    show = aepsMatmProviders.includes(opt.value);
                } else if (isAadhaarDeposit) {
                    show = aadhaarDepositProviders.includes(opt.value);
                } else if (isDepositWithdraw) {
                    show = depositWithdrawProviders.includes(opt.value);
                } else if (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(txnType.value)) {
                    show = ['online(parsu)', 'online(shop)', 'online(dalai)', 'Airtel(Parsu)', 'Airtel(Dalai)', 'Roinet(Parsu)', 'Roinet(Dalai)', 'SpiceMoney'].includes(opt.value);
                } else if (isCredit || isEmiLinked || ['JIO_RECHARGE', 'JIO_TOPUP', 'ONLINE_WORK', 'DAMAGED_RECOVERY', 'ADD_CAPITAL', 'SHARE_WITHDRAWN'].includes(txnType.value)) {
                    show = ['Cash', 'Online'].includes(opt.value);
                }
                opt.style.display = show ? '' : 'none';
                opt.hidden = !show;
                opt.disabled = !show;
            });

            // If current selected option is now hidden, reset to empty
            if (txnProvider.selectedOptions[0] && (txnProvider.selectedOptions[0].style.display === 'none' || txnProvider.selectedOptions[0].disabled)) {
                txnProvider.value = '';
            }
        }

        if (['QR_WITHDRAWAL', 'ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'].includes(txnType.value)) {
            const qrWallets = ['Airtel(Parsu)', 'Airtel(Dalai)', 'Roinet(Parsu)', 'Roinet(Dalai)', 'SpiceMoney'];
            const cspWallets = ['Airtel(Parsu)', 'Airtel(Dalai)', 'Roinet(Parsu)', 'Roinet(Dalai)', 'SpiceMoney', 'Cgb Bc(Parsu)', 'Cgb Bc(Dalai)'];
            const onlineWallets = ['online(parsu)', 'online(shop)', 'online(dalai)'];
            Array.from(txnQrWallet.options).forEach(opt => {
                if (!opt.value) return;
                let show = true;
                if (txnType.value === 'ONLINE_EXCHANGE') {
                    show = onlineWallets.includes(opt.value);
                } else if (txnType.value === 'CSP_WALLET_LOAD') {
                    show = cspWallets.includes(opt.value);
                } else if (txnType.value === 'QR_WITHDRAWAL') {
                    show = qrWallets.includes(opt.value);
                }
                opt.style.display = show ? '' : 'none';
                opt.hidden = !show;
                opt.disabled = !show;
            });
            if (txnQrWallet.selectedOptions[0] && (txnQrWallet.selectedOptions[0].style.display === 'none' || txnQrWallet.selectedOptions[0].disabled)) {
                txnQrWallet.value = '';
            }
        }


        if (remainingTypes.includes(txnType.value)) {
            remainingContainer.classList.remove('hidden');
        } else {
            remainingContainer.classList.add('hidden');
            txnRemaining.value = '';
        }

        // Bank Name Visibility
        if (['AEPS', 'MATM', 'SETTLEMENT', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT', 'OPEN_ACCOUNT', 'AADHAAR_PAY', 'AADHAAR_DEPOSIT'].includes(txnType.value)) {
            bankContainer.classList.remove('hidden');
            const bankLabel = bankContainer.querySelector('label');
            const isCashMove = ['CASH_WITHDRAWAL', 'CASH_DEPOSIT'].includes(txnType.value);
            if (bankLabel) bankLabel.innerText = isCashMove ? 'Bank Account' : 'Bank Name';
            
            const txnBankSelect = document.getElementById('txn-bank-select');
            const customContainer = document.getElementById('custom-bank-select-container');
            if (isCashMove) {
                if (txnBank) {
                    txnBank.classList.add('hidden');
                    txnBank.required = false;
                }
                if (txnBankWrapper) txnBankWrapper.classList.add('hidden');
                if (customContainer) customContainer.classList.remove('hidden');
            } else {
                if (customContainer) customContainer.classList.add('hidden');
                if (txnBankSelect) {
                    txnBankSelect.value = '';
                }
                const customSearch = document.getElementById('custom-bank-search');
                if (customSearch) customSearch.value = '';
                if (txnBankWrapper) txnBankWrapper.classList.remove('hidden');
                if (txnBank) {
                    txnBank.classList.remove('hidden');
                    txnBank.placeholder = 'Enter or select bank...';
                }
            }

            if (txnType.value === 'OPEN_ACCOUNT') {
                const provVal = (txnProvider ? txnProvider.value : '').trim();
                if (provVal.toLowerCase().includes('airtel')) {
                    if (txnBank) txnBank.value = 'Airtel Payments Bank';
                    if (!editingTxnId && txnAmount && txnAmount.value === '0') {
                        txnAmount.value = '';
                    }
                } else if (provVal.toLowerCase().includes('crgb') || provVal.toLowerCase().includes('cgb')) {
                    if (txnBank) txnBank.value = 'Chhattisgarh Grameen Bank';
                    if (!editingTxnId && txnAmount && (!txnAmount.value || txnAmount.value === '')) {
                        txnAmount.value = '0';
                    }
                }
            }
            if (window.updateTxnBankInputLogo) window.updateTxnBankInputLogo();
        } else {
            bankContainer.classList.add('hidden');
            if (txnBank) txnBank.value = '';
            if (txnBankWrapper) txnBankWrapper.classList.add('hidden');
            if (window.updateTxnBankInputLogo) window.updateTxnBankInputLogo();
            const txnBankSelect = document.getElementById('txn-bank-select');
            if (txnBankSelect) {
                txnBankSelect.value = '';
            }
            const customSearch = document.getElementById('custom-bank-search');
            if (customSearch) customSearch.value = '';
            const customContainer = document.getElementById('custom-bank-select-container');
            if (customContainer) customContainer.classList.add('hidden');
        }

        if (txnType.value === 'CASH_WITHDRAWAL') {
            if (methodContainer) methodContainer.classList.remove('hidden');
        } else {
            if (methodContainer) methodContainer.classList.add('hidden');
            if (txnMethod) txnMethod.value = 'ATM';
        }

        if (txnNote) {
            if (['CREDIT_RECEIVED', 'CUST_MONEY_IN', 'CUST_MONEY_OUT'].includes(txnType.value)) {
                txnNote.setAttribute('list', 'customer-list');
                populateCustomerSuggestions();
            } else {
                txnNote.removeAttribute('list');
            }
        }

        // Reset order for all form containers
        [providerContainer, bankContainer, methodContainer, amountFieldContainer, remainingContainer, noteFieldContainer, remarkFieldContainer, addressFieldContainer, loanCompanyFieldContainer, conditionalContainer, laminationSizeContainer, quantityFieldContainer, chargesFieldContainer, chargesModeContainer, depositByContainer, receivedInContainer, chargesAccountContainer].forEach(c => {
            if (c) c.style.order = '0';
        });

        // Reset tabIndexes to defaults
        if (txnProvider) txnProvider.tabIndex = 2;
        if (txnBank) txnBank.tabIndex = 2;
        const customBankSearch = document.getElementById('custom-bank-search');
        if (customBankSearch) customBankSearch.tabIndex = 2;
        if (txnMethod) txnMethod.tabIndex = 2;
        if (txnReason) txnReason.tabIndex = 2;
        if (txnAmount) txnAmount.tabIndex = 3;
        if (txnRemaining) txnRemaining.tabIndex = 3;
        if (txnNote) txnNote.tabIndex = 4;
        if (txnPendingCustomerSelect) txnPendingCustomerSelect.tabIndex = 4;
        if (txnCreditCustomerSelect) txnCreditCustomerSelect.tabIndex = 4;
        if (txnExpenseType) txnExpenseType.tabIndex = 4;
        if (txnRemark) txnRemark.tabIndex = 4;
        if (txnAddress) txnAddress.tabIndex = 5;
        if (customVillageSearch) customVillageSearch.tabIndex = 5;
        if (txnLoanCompany) txnLoanCompany.tabIndex = 6;
        if (txnConditional) txnConditional.tabIndex = 6;
        if (txnLaminationSize) txnLaminationSize.tabIndex = 6;
        if (txnQuantity) txnQuantity.tabIndex = 6;
        if (txnCharges) txnCharges.tabIndex = 7;
        if (txnChargesType) txnChargesType.tabIndex = 8;
        if (txnChargesAccount) txnChargesAccount.tabIndex = 9;
        if (txnDepositBy) txnDepositBy.tabIndex = 2;
        if (txnReceivedIn) txnReceivedIn.tabIndex = 2;

        if (txnType.value === 'ONLINE_WORK') {
            if (noteFieldContainer) noteFieldContainer.style.order = '1';
            if (amountFieldContainer) amountFieldContainer.style.order = '2';
            if (depositByContainer) depositByContainer.style.order = '3';
            if (providerContainer) providerContainer.style.order = '4';
            if (receivedInContainer) receivedInContainer.style.order = '5';
            if (chargesFieldContainer) chargesFieldContainer.style.order = '6';
            if (chargesModeContainer) chargesModeContainer.style.order = '7';
            if (chargesAccountContainer) chargesAccountContainer.style.order = '8';

            // Match tab order to visual order for ONLINE_WORK
            if (txnNote) txnNote.tabIndex = 2;
            if (txnAmount) txnAmount.tabIndex = 3;
            if (txnDepositBy) txnDepositBy.tabIndex = 4;
            if (txnProvider) txnProvider.tabIndex = 5;
            if (txnReceivedIn) txnReceivedIn.tabIndex = 6;
            if (txnCharges) txnCharges.tabIndex = 7;
            if (txnChargesType) txnChargesType.tabIndex = 8;
            if (txnChargesAccount) txnChargesAccount.tabIndex = 9;
        }
    };

    if (txnType) {
        txnType.addEventListener('change', () => {
            if (txnType.value === 'CREDIT_GIVEN') {
                populateCreditCustomerDropdown(true);
            }
            updateConditionalField();
        });
        if (txnAmount) txnAmount.addEventListener('input', updateConditionalField);
    }
    if (txnProvider) {
        txnProvider.addEventListener('change', updateConditionalField);
    }
    const attachSelectQuickLetterNav = (selectEl) => {
        if (!selectEl) return;
        selectEl.addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.altKey || e.metaKey || e.key.length !== 1 || !/^[a-z0-9]$/i.test(e.key)) return;
            const ch = e.key.toLowerCase();
            const visibleMatches = Array.from(selectEl.options).filter(opt => {
                if (!opt.value || opt.disabled || opt.hidden || opt.style.display === 'none') return false;
                return String(opt.text || opt.value).trim().toLowerCase().startsWith(ch);
            });
            if (visibleMatches.length === 0) return;
            e.preventDefault();
            const curIdx = visibleMatches.findIndex(opt => opt.value === selectEl.value);
            const nextOpt = curIdx >= 0 ? visibleMatches[(curIdx + 1) % visibleMatches.length] : visibleMatches[0];
            selectEl.value = nextOpt.value;
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
        });
    };
    attachSelectQuickLetterNav(txnProvider);
    attachSelectQuickLetterNav(txnQrWallet);
    if (txnChargesType) {
        txnChargesType.addEventListener('change', updateConditionalField);
    }
    updateConditionalField();
    if (txnType) {
        txnType.focus();
        setTimeout(() => txnType.focus(), 50);
    }

    function showValidationToast(msg) {
        let container = document.getElementById('validation-toast-container');
        if (!container) {
            container = document.createElement('div');
            container.id = 'validation-toast-container';
            container.className = 'fixed top-6 right-6 z-[9999] flex flex-col gap-2.5 pointer-events-none max-w-sm w-full px-4 sm:px-0';
            document.body.appendChild(container);
        }
        
        const toast = document.createElement('div');
        toast.className = 'pointer-events-auto flex items-center gap-3.5 px-4.5 py-4 bg-rose-600/95 dark:bg-rose-500/95 backdrop-blur-xl text-white rounded-2xl shadow-2xl border border-white/20 transform translate-x-full opacity-0 transition-all duration-300 ease-out';
        toast.innerHTML = `
            <span class="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center shrink-0 shadow-inner">
                <span class="material-symbols-outlined text-xl font-bold">error</span>
            </span>
            <div class="flex flex-col leading-tight">
                <span class="text-[10px] font-black uppercase tracking-widest text-white/80">Validation Alert</span>
                <span class="text-sm font-bold text-white mt-0.5">${msg}</span>
            </div>
        `;
        container.appendChild(toast);
        
        requestAnimationFrame(() => {
            toast.classList.remove('translate-x-full', 'opacity-0');
        });
        
        setTimeout(() => {
            toast.classList.add('translate-x-full', 'opacity-0');
            setTimeout(() => toast.remove(), 350);
        }, 4000);
    }

    function validateDailyTxnForm() {
        form.querySelectorAll('.border-rose-500').forEach(el => {
            el.classList.remove('border-rose-500', 'ring-2', 'ring-rose-500', 'animate-shake');
        });

        const valType = txnType ? txnType.value.trim() : '';
        if (!valType) {
            return { valid: false, element: txnType, message: 'Please select a Transaction Type' };
        }

        const isVisible = (el) => {
            if (!el) return false;
            const container = el.closest('div[id]');
            if (container && container.classList.contains('hidden')) return false;
            if (el.classList.contains('hidden') || el.style.display === 'none') return false;
            return true;
        };

        if (isVisible(txnProvider)) {
            if (!txnProvider.value.trim()) {
                const labelText = txnProvider.closest('div').querySelector('label')?.innerText || 'Service Provider / Mode';
                return { valid: false, element: txnProvider, message: `Please select ${labelText}` };
            }
        }

        // CSP Subscription Provider validation
        if (valType === 'CSP_SUBSCRIPTION') {
            const cspSubContainer = document.getElementById('csp-subscription-provider-container');
            const cspProvEl = document.getElementById('txn-csp-provider');
            if (cspSubContainer && !cspSubContainer.classList.contains('hidden')) {
                if (!cspProvEl || !cspProvEl.value.trim()) {
                    return { valid: false, element: cspProvEl, message: 'Please select a CSP Provider' };
                }
            }
        }

        const bankContainer = document.getElementById('bank-field-container');
        if (bankContainer && !bankContainer.classList.contains('hidden')) {
            const customBankContainer = document.getElementById('custom-bank-select-container');
            if (customBankContainer && !customBankContainer.classList.contains('hidden')) {
                const txnBankSelect = document.getElementById('txn-bank-select');
                if (!txnBankSelect || !txnBankSelect.value.trim()) {
                    const selBox = document.getElementById('custom-bank-selected-box') || customBankContainer;
                    return { valid: false, element: selBox, message: 'Please select a Bank Account' };
                }
            } else if (isVisible(txnBank)) {
                if (!txnBank.value.trim()) {
                    return { valid: false, element: txnBank, message: 'Please enter or select a Bank Name' };
                }
            }
        }

        const methodContainer = document.getElementById('method-field-container');
        if (methodContainer && !methodContainer.classList.contains('hidden')) {
            const txnMethod = document.getElementById('txn-method');
            if (txnMethod && !txnMethod.value.trim()) {
                return { valid: false, element: txnMethod, message: 'Please select a Withdrawal Method' };
            }
        }

        if (isVisible(txnAmount)) {
            if (txnAmount.value.trim() === '') {
                const labelText = document.getElementById('amount-label')?.innerText || 'Amount';
                return { valid: false, element: txnAmount, message: `Please enter ${labelText}` };
            }
            const amtVal = parseFloat(txnAmount.value);
            if (isNaN(amtVal) || (amtVal <= 0 && txnType.value !== 'OPEN_ACCOUNT')) {
                const labelText = document.getElementById('amount-label')?.innerText || 'Amount';
                return { valid: false, element: txnAmount, message: `Please enter a valid ${labelText} (> 0)` };
            }
            if (amtVal < 0) {
                const labelText = document.getElementById('amount-label')?.innerText || 'Amount';
                return { valid: false, element: txnAmount, message: `Please enter a valid ${labelText} (>= 0)` };
            }
        }

        const remainingContainer = document.getElementById('remaining-field-container');
        if (remainingContainer && !remainingContainer.classList.contains('hidden')) {
            const txnRemaining = document.getElementById('txn-remaining');
            if (txnRemaining && txnRemaining.value.trim() === '') {
                return { valid: false, element: txnRemaining, message: 'Please enter Remaining Amount' };
            }
        }

        const existingEditTxn = editingTxnId ? allTxnsForDate.find(t => t.id === editingTxnId) : null;
        const isLegacyLoanRepayEdit = Boolean(
            valType === 'LOAN_REPAYMENT' &&
            existingEditTxn &&
            existingEditTxn.type === 'LOAN_REPAYMENT' &&
            !existingEditTxn.loanCompany &&
            !existingEditTxn.note &&
            !existingEditTxn.address
        );

        const noteContainer = document.getElementById('note-field-container');
        if (noteContainer && !noteContainer.classList.contains('hidden')) {
            const txnExpenseType = document.getElementById('txn-expense-type');
            const txnPendingCustomerSelect = document.getElementById('txn-pending-customer-select');
            const txnCreditCustSelect = document.getElementById('txn-credit-customer-select');
            if (isVisible(txnExpenseType)) {
                if (!txnExpenseType.value.trim()) {
                    return { valid: false, element: txnExpenseType, message: 'Please select Expense Type' };
                }
            } else if (isVisible(txnPendingCustomerSelect)) {
                if (!txnPendingCustomerSelect.value.trim()) {
                    return { valid: false, element: txnPendingCustomerSelect, message: 'Please select Customer Name or Add New Customer' };
                }
                if (txnPendingCustomerSelect.value === '__NEW__' && (!txnNote || !txnNote.value.trim())) {
                    return { valid: false, element: txnNote, message: 'Please enter New Customer Name' };
                }
            } else if (isVisible(txnCreditCustSelect)) {
                if (!txnCreditCustSelect.value.trim()) {
                    return { valid: false, element: txnCreditCustSelect, message: 'Please select Customer Name or Add New Customer' };
                }
                if (txnCreditCustSelect.value === '__NEW__' && (!txnNote || !txnNote.value.trim())) {
                    return { valid: false, element: txnNote, message: 'Please enter New Customer Name' };
                }
            } else if (isVisible(txnNote) && !isLegacyLoanRepayEdit) {
                if (!txnNote.value.trim()) {
                    const labelText = noteContainer.querySelector('label')?.innerText || 'Customer Name';
                    return { valid: false, element: txnNote, message: `Please enter ${labelText}` };
                }
            }
        }

        const remarkContainer = document.getElementById('remark-field-container');
        if (remarkContainer && !remarkContainer.classList.contains('hidden')) {
            const txnRemark = document.getElementById('txn-remark');
            if (txnRemark && !txnRemark.value.trim()) {
                const labelText = remarkContainer.querySelector('label')?.innerText || 'Note / Remark';
                return { valid: false, element: txnRemark, message: `Please enter ${labelText}` };
            }
        }

        const addressContainer = document.getElementById('address-field-container');
        if (addressContainer && !addressContainer.classList.contains('hidden') && !isLegacyLoanRepayEdit) {
            const txnAddress = document.getElementById('txn-address');
            const customVillageSearchEl = document.getElementById('custom-village-search');
            if (txnAddress && !txnAddress.value.trim()) {
                return { valid: false, element: customVillageSearchEl || txnAddress, message: 'Please select Village / Address or + Add New Village' };
            }
        }

        const loanCompanyContainer = document.getElementById('loan-company-field-container');
        if (loanCompanyContainer && !loanCompanyContainer.classList.contains('hidden') && !isLegacyLoanRepayEdit) {
            const txnLoanComp = document.getElementById('txn-loan-company');
            if (txnLoanComp && !txnLoanComp.value.trim()) {
                return { valid: false, element: txnLoanComp, message: 'Please enter Loan Company Name' };
            }
        }

        const conditionalContainer = document.getElementById('conditional-field-container');
        if (conditionalContainer && !conditionalContainer.classList.contains('hidden')) {
            const txnConditional = document.getElementById('txn-conditional');
            if (txnConditional && !txnConditional.value.trim()) {
                const labelText = document.getElementById('conditional-label')?.innerText || 'Aadhar / Debit Card';
                return { valid: false, element: txnConditional, message: `Please enter ${labelText}` };
            }
        }

        const laminationContainer = document.getElementById('lamination-size-container');
        if (laminationContainer && !laminationContainer.classList.contains('hidden')) {
            const txnLaminationSize = document.getElementById('txn-lamination-size');
            if (txnLaminationSize && !txnLaminationSize.value.trim()) {
                return { valid: false, element: txnLaminationSize, message: 'Please select Lamination Size' };
            }
        }

        const quantityContainer = document.getElementById('quantity-field-container');
        if (quantityContainer && !quantityContainer.classList.contains('hidden')) {
            const txnQuantity = document.getElementById('txn-quantity');
            if (txnQuantity && !txnQuantity.value.trim()) {
                const labelText = document.getElementById('quantity-label')?.innerText || 'Pages / Quantity';
                return { valid: false, element: txnQuantity, message: `Please enter ${labelText}` };
            }
            const qtyVal = parseInt(txnQuantity.value);
            if (isNaN(qtyVal) || qtyVal <= 0) {
                const labelText = document.getElementById('quantity-label')?.innerText || 'Pages / Quantity';
                return { valid: false, element: txnQuantity, message: `Please enter valid ${labelText} (> 0)` };
            }
        }


        const accNumberContainer = document.getElementById('acc-number-container');
        if (accNumberContainer && !accNumberContainer.classList.contains('hidden')) {
            const txnAccNumber = document.getElementById('txn-acc-number');
            if (txnAccNumber && !txnAccNumber.value.trim()) {
                return { valid: false, element: txnAccNumber, message: 'Please enter Account Number' };
            }
        }

        const accMobileContainer = document.getElementById('acc-mobile-container');
        if (accMobileContainer && !accMobileContainer.classList.contains('hidden')) {
            const txnAccMobile = document.getElementById('txn-acc-mobile');
            if (txnAccMobile && (!txnAccMobile.value.trim() || txnAccMobile.value.trim().length !== 10)) {
                return { valid: false, element: txnAccMobile, message: 'Please enter a valid 10-digit Mobile Number' };
            }
        }

        const chargesContainer = document.getElementById('charges-field-container');
        if (chargesContainer && !chargesContainer.classList.contains('hidden')) {
            const txnCharges = document.getElementById('txn-charges');
            if (txnCharges && txnCharges.value.trim() === '') {
                return { valid: false, element: txnCharges, message: 'Please enter Charges (e.g. 0)' };
            }
        }
        
        const providerChargeContainer = document.getElementById('provider-charge-container');
        if (providerChargeContainer && !providerChargeContainer.classList.contains('hidden')) {
            const txnProviderCharge = document.getElementById('txn-provider-charge');
            if (txnProviderCharge && txnProviderCharge.value.trim() === '') {
                return { valid: false, element: txnProviderCharge, message: 'Please enter Provider Charge' };
            }
        }

        const chargesModeContainer = document.getElementById('charges-mode-container');
        if (chargesModeContainer && !chargesModeContainer.classList.contains('hidden')) {
            const txnChargesType = document.getElementById('txn-charges-type');
            if (txnChargesType && !txnChargesType.value.trim()) {
                const labelText = chargesModeContainer.querySelector('label')?.innerText || 'Charges Mode';
                return { valid: false, element: txnChargesType, message: `Please select ${labelText}` };
            }
        }

        if (isVisible(txnDepositBy)) {
            if (!txnDepositBy.value.trim()) {
                const labelText = document.getElementById('depositby-label')?.innerText || 'Deposit By';
                return { valid: false, element: txnDepositBy, message: `Please select ${labelText}` };
            }
        }

        if (isVisible(txnReceivedIn)) {
            if (!txnReceivedIn.value.trim()) {
                const labelText = document.getElementById('receivedin-label')?.innerText || 'Received In';
                return { valid: false, element: txnReceivedIn, message: `Please select ${labelText}` };
            }
        }

        if (isVisible(txnChargesAccount)) {
            if (!txnChargesAccount.value.trim()) {
                const labelText = document.getElementById('charges-account-label')?.innerText || 'Charges Account';
                return { valid: false, element: txnChargesAccount, message: `Please select ${labelText}` };
            }
        }

        return { valid: true };
    }

    const hasAddEntryForDate = (dateStr) => {
        if (!dateStr) return false;
        const formats = typeof getPossibleDateFormats === 'function' ? getPossibleDateFormats(dateStr) : [dateStr];
        return (window._entriesCache || []).some(entry => entry && formats.includes(entry.date));
    };

    const applyDailyTxnAddEntryLock = (dateStr) => {
        const targetDate = dateStr || (txnViewDate ? txnViewDate.value : currentSelectedDate);
        const hasEntry = hasAddEntryForDate(targetDate);
        const shouldBlockNew = Boolean(hasEntry && !editingTxnId);
        const banner = document.getElementById('dtxn-entry-locked-banner');
        const bannerTxt = document.getElementById('dtxn-entry-locked-text');
        if (banner) {
            banner.classList.toggle('hidden', !shouldBlockNew);
        }
        if (bannerTxt && shouldBlockNew && targetDate) {
            const parts = String(targetDate).split('-');
            const niceDate = parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : targetDate;
            bannerTxt.textContent = `Daily entry for ${niceDate} has already been saved on the Add Entry page — new transaction entry is blocked.`;
        }
        if (form) {
            const wasBlocked = form.dataset.entryBlocked === '1';
            if (shouldBlockNew && !wasBlocked) {
                form.querySelectorAll('input, select, textarea').forEach(el => {
                    el.dataset.preBlockDisabled = el.disabled ? '1' : '0';
                    el.disabled = true;
                });
                form.dataset.entryBlocked = '1';
            } else if (!shouldBlockNew && wasBlocked) {
                form.querySelectorAll('input, select, textarea').forEach(el => {
                    if (el.dataset.preBlockDisabled === '0') {
                        el.disabled = false;
                    }
                    delete el.dataset.preBlockDisabled;
                });
                form.dataset.entryBlocked = '0';
            }
            const submitBtn = form.querySelector('button[type="submit"]');
            if (submitBtn) {
                submitBtn.disabled = shouldBlockNew;
                submitBtn.classList.toggle('opacity-50', shouldBlockNew);
                submitBtn.classList.toggle('cursor-not-allowed', shouldBlockNew);
                if (shouldBlockNew) {
                    submitBtn.innerHTML = '<span class="material-symbols-outlined">lock</span> Entry Blocked';
                } else if (!editingTxnId && wasBlocked) {
                    submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                }
            }
        }
        return shouldBlockNew;
    };
    window.addEventListener('entriesCacheUpdated', () => {
        if (document.body.contains(form)) {
            applyDailyTxnAddEntryLock(currentSelectedDate);
        }
    });

    // Attach Submit Listener EARLY
    form.onsubmit = async (e) => {
        e.preventDefault();
        console.log('Save Button Clicked - Starting process');
        
        const submitBtn = form.querySelector('button[type="submit"]');
        const activeTxnDate = (txnViewDate ? txnViewDate.value : currentSelectedDate) || currentSelectedDate;

        if (!editingTxnId) {
            let entryExists = hasAddEntryForDate(activeTxnDate);
            if (!entryExists && db) {
                try {
                    const formats = typeof getPossibleDateFormats === 'function' ? getPossibleDateFormats(activeTxnDate) : [activeTxnDate];
                    const snap = await getDocs(query(collection(db, 'entries'), where('date', 'in', formats)));
                    entryExists = !snap.empty;
                } catch (chkErr) {
                    console.warn('[DailyTxn] Entry existence check skipped:', chkErr);
                }
            }
            if (entryExists) {
                applyDailyTxnAddEntryLock(activeTxnDate);
                const parts = String(activeTxnDate).split('-');
                const niceDate = parts.length === 3 ? `${parts[2]}-${parts[1]}-${parts[0]}` : activeTxnDate;
                if (typeof Swal !== 'undefined') {
                    Swal.fire({
                        icon: 'warning',
                        title: 'New Entry Blocked',
                        text: `Daily entry for ${niceDate} has already been saved on the Add Entry page. Adding new transactions for this date is not allowed.`,
                        confirmButtonColor: '#e11d48'
                    });
                } else {
                    alert(`Daily entry for ${niceDate} is already saved on Add Entry. New transactions are blocked.`);
                }
                return;
            }
        }
        
        const validation = validateDailyTxnForm();
        if (!validation.valid) {
            showValidationToast(validation.message);
            if (validation.element) {
                validation.element.classList.add('border-rose-500', 'ring-2', 'ring-rose-500', 'animate-shake');
                validation.element.scrollIntoView({ behavior: 'smooth', block: 'center' });
                validation.element.focus();
            }
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
            }
            return;
        }

        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<span class="material-symbols-outlined animate-spin">sync</span> Saving...';
        }

        try {
            const chargesOnlyTypes = ['PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION', 'OTHER_INCOME'];
            const isChargesOnly = chargesOnlyTypes.includes(txnType.value);
            
            const amountVal = isChargesOnly ? 0 : parseFloat(txnAmount.value);
            const chargesVal = parseFloat(txnCharges.value || 0);

            // Strict Customer Validation for Credit and Customer Deposit Transactions (skip when explicitly adding a new Credit Given customer)
            const isAddingNewCreditCustomer = txnType.value === 'CREDIT_GIVEN' && txnCreditCustomerSelect && txnCreditCustomerSelect.value === '__NEW__';
            if (['CREDIT_GIVEN', 'CREDIT_RECEIVED', 'CUST_MONEY_IN', 'CUST_MONEY_OUT'].includes(txnType.value) && !isAddingNewCreditCustomer) {
                const isDeposit = ['CUST_MONEY_IN', 'CUST_MONEY_OUT'].includes(txnType.value);
                const customers = await loadCustomers(isDeposit ? 'deposit_customers' : 'customers');
                const inputName = txnNote.value.trim().toLowerCase();
                const exists = customers.some(c => c.name && c.name.trim().toLowerCase() === inputName);
                if (!exists) {
                    Swal.fire({
                        icon: 'error',
                        title: 'Customer Not Found',
                        text: isDeposit ? 'Please add customer first in Customer Deposit page.' : 'Please add customer first in Credit Ledger page.',
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
            }

            const existingTxn = editingTxnId ? allTxnsForDate.find(t => t.id === editingTxnId) : null;

            // Validation & Checks for Cash Movements
            if (['CASH_WITHDRAWAL', 'CASH_DEPOSIT'].includes(txnType.value)) {
                const txnBankSelect = document.getElementById('txn-bank-select');
                const selectedBankVal = txnBankSelect ? txnBankSelect.value.trim() : (txnBank ? txnBank.value.trim() : '');
                let effOnline = currentAvailableOnline;
                let effCash = currentAvailableCash;
                if (existingTxn && existingTxn.type === 'CASH_WITHDRAWAL') {
                    effOnline += parseFloat(existingTxn.amount || 0);
                    effCash -= parseFloat(existingTxn.amount || 0);
                } else if (existingTxn && existingTxn.type === 'CASH_DEPOSIT') {
                    effCash += parseFloat(existingTxn.amount || 0);
                    effOnline -= parseFloat(existingTxn.amount || 0);
                }
                if (txnType.value === 'CASH_WITHDRAWAL' && amountVal > effOnline) {
                    Swal.fire({
                        icon: 'error',
                        title: 'Insufficient Online Balance',
                        text: `You only have ₹ ${effOnline.toLocaleString('en-IN')} available online to withdraw. Please check your account balances.`,
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
                if (txnType.value === 'CASH_DEPOSIT' && amountVal > effCash) {
                    Swal.fire({
                        icon: 'error',
                        title: 'Insufficient Cash Balance',
                        text: `You only have ₹ ${effCash.toLocaleString('en-IN')} available in cash to deposit. Please check your shop cash balance.`,
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
                if (amountVal > 50000) {
                    const actionText = txnType.value === 'CASH_WITHDRAWAL' ? 'withdraw' : 'deposit';
                    const confirm = await Swal.fire({
                        icon: 'warning',
                        title: 'Large Cash Movement',
                        text: `Are you sure you want to ${actionText} ₹ ${amountVal.toLocaleString('en-IN')}?`,
                        showCancelButton: true,
                        confirmButtonColor: '#10b981',
                        cancelButtonColor: '#6b7280',
                        confirmButtonText: 'Yes, proceed'
                    });
                    if (!confirm.isConfirmed) {
                        if (submitBtn) {
                            submitBtn.disabled = false;
                            submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                        }
                        return;
                    }
                }
            }

            // Cash Sufficiency Check for AEPS, MATM, WITHDRAWAL, DAMAGED_CURRENCY
            if (['AEPS', 'MATM', 'WITHDRAWAL', 'DAMAGED_CURRENCY', 'AADHAAR_PAY'].includes(txnType.value)) {
                let effCash = currentAvailableCash;
                if (existingTxn && ['AEPS', 'MATM', 'WITHDRAWAL', 'DAMAGED_CURRENCY', 'AADHAAR_PAY'].includes(existingTxn.type)) {
                    effCash += parseFloat(existingTxn.amount || 0);
                }
                if (amountVal > effCash) {
                    Swal.fire({
                        icon: 'error',
                        title: 'Insufficient Cash',
                        text: `You only have ₹ ${effCash.toLocaleString('en-IN')} available in cash. Please add more cash or check your balances.`,
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
            }

            // Online Sufficiency Check for DEPOSIT
            if (['DEPOSIT', 'AADHAAR_DEPOSIT'].includes(txnType.value)) {
                let effOnline = currentAvailableOnline;
                if (existingTxn && ['DEPOSIT', 'AADHAAR_DEPOSIT'].includes(existingTxn.type)) {
                    effOnline += parseFloat(existingTxn.amount || 0);
                }
                if (amountVal > effOnline) {
                    Swal.fire({
                        icon: 'error',
                        title: 'Insufficient Online Balance',
                        text: `You only have ₹ ${effOnline.toLocaleString('en-IN')} available online. Please check your account balances.`,
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
            }

            // Sufficiency Check for SHARE_WITHDRAWN
            if (txnType.value === 'SHARE_WITHDRAWN') {
                let available = txnProvider.value === 'Online' ? currentAvailableOnline : currentAvailableCash;
                if (existingTxn && existingTxn.type === 'SHARE_WITHDRAWN' && existingTxn.provider === txnProvider.value) {
                    available += parseFloat(existingTxn.amount || 0);
                }
                const mode = txnProvider.value || 'Cash';
                if (amountVal > available) {
                    Swal.fire({
                        icon: 'error',
                        title: `Insufficient ${mode} Balance`,
                        text: `You only have ₹ ${available.toLocaleString('en-IN')} available in ${mode.toLowerCase()}.`,
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
            }

            // Jio Sufficiency Check for JIO_RECHARGE
            if (txnType.value === 'JIO_RECHARGE') {
                let effJio = currentAvailableJio;
                if (existingTxn && existingTxn.type === 'JIO_RECHARGE') {
                    effJio += parseFloat(existingTxn.amount || 0);
                }
                if (amountVal > effJio) {
                    Swal.fire({
                        icon: 'error',
                        title: 'Insufficient Jio Balance',
                        text: `You only have ₹ ${effJio.toLocaleString('en-IN')} available in Jio. Please add funds to Jio balance first.`,
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
            }

            // Damaged Currency Sufficiency Check for DAMAGED_RECOVERY
            if (txnType.value === 'DAMAGED_RECOVERY') {
                let effDamaged = currentAvailableDamaged;
                if (existingTxn && existingTxn.type === 'DAMAGED_RECOVERY') {
                    effDamaged += parseFloat(existingTxn.amount || 0);
                }
                if (amountVal > effDamaged) {
                    Swal.fire({
                        icon: 'error',
                        title: 'Insufficient Damaged Balance',
                        text: `You only have ₹ ${effDamaged.toLocaleString('en-IN')} available in damaged currency. You cannot recover more than what you have.`,
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
            }

            // Settlement Sufficiency Check
            if (txnType.value === 'SETTLEMENT') {
                const provider = txnProvider.value;
                let available = 0;
                let providerName = provider;

                if (provider === 'Roinet(Parsu)') { available = currentAvailableRoinet1; }
                else if (provider === 'Roinet(Dalai)') { available = currentAvailableRoinet2; }
                else if (provider === 'Airtel(Parsu)') { available = currentAvailableAirtel1; }
                else if (provider === 'Airtel(Dalai)') { available = currentAvailableAirtel2; }
                else if (provider === 'SpiceMoney') { available = currentAvailableSpiceMoney; }
                else if (provider.includes('Dalai') && (provider.includes('Crgb') || provider.includes('Cgb'))) { available = currentAvailableCgb2; }
                else if (provider.includes('Parsu') && (provider.includes('Crgb') || provider.includes('Cgb'))) { available = currentAvailableCgb1; }
                else if (provider === 'Crgb Bc' || provider.includes('Cgb')) { available = currentAvailableCrgb; }
                else {
                    available = currentAvailableOnline;
                    providerName = provider || 'Selected Provider';
                }

                if (existingTxn && existingTxn.type === 'SETTLEMENT' && existingTxn.provider === provider) {
                    available += parseFloat(existingTxn.amount || 0);
                    available += parseFloat(existingTxn.charges || 0);
                }

                if (amountVal > available) {
                    Swal.fire({
                        icon: 'error',
                        title: 'Insufficient Provider Balance',
                        text: `The ${providerName} ID only has ₹ ${available.toLocaleString('en-IN')} available. You cannot settle more than what is in the ID.`,
                        confirmButtonColor: '#7c3aed'
                    });
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return;
                }
            }


            const capitalizeWords = (str) => {
                if (!str) return "";
                return str.split(' ').map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()).join(' ');
            };

            const isEmiTxnSave = ['EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'].includes(txnType.value);
            const isOnlineEmiSave = isEmiTxnSave && txnProvider && txnProvider.value === 'Online';
            const emiPreservedMeta = (isEmiTxnSave && existingTxn) ? {
                ...(existingTxn.emiPaymentId ? { emiPaymentId: existingTxn.emiPaymentId } : {}),
                ...(existingTxn.emiAccountId ? { emiAccountId: existingTxn.emiAccountId } : {}),
                ...(existingTxn.emiAccountCode ? { emiAccountCode: existingTxn.emiAccountCode } : {}),
                ...(existingTxn.receiptNo ? { receiptNo: existingTxn.receiptNo } : {}),
                ...(existingTxn.emiComponent ? { emiComponent: existingTxn.emiComponent } : {}),
                ...(existingTxn.totalPaymentAmount !== undefined ? { totalPaymentAmount: existingTxn.totalPaymentAmount } : {}),
                ...(existingTxn.allocatedPrincipal !== undefined ? { allocatedPrincipal: existingTxn.allocatedPrincipal } : {}),
                ...(existingTxn.allocatedInterest !== undefined ? { allocatedInterest: existingTxn.allocatedInterest } : {}),
                ...(existingTxn.customerId ? { customerId: existingTxn.customerId } : {}),
                ...(existingTxn.customerCode ? { customerCode: existingTxn.customerCode } : {}),
                ...(existingTxn.customerName ? { customerName: existingTxn.customerName } : {}),
                ...(existingTxn.dealerName ? { dealerName: existingTxn.dealerName } : {}),
                ...(existingTxn.reversedPaymentId ? { reversedPaymentId: existingTxn.reversedPaymentId } : {}),
                ...(txnType.value === 'EMI_DISBURSEMENT' ? { dealerAmount: amountVal } : {})
            } : {};

            const newTxn = {
                type: txnType.value,
                amount: amountVal,
                branch: (isEmiTxnSave && existingTxn?.branch) ? existingTxn.branch : (localStorage.getItem('selected_branch') || 'Branch-1'),
                method: txnType.value === 'CASH_WITHDRAWAL' ? (txnMethod ? txnMethod.value : 'ATM') : '',
                charges: isEmiTxnSave ? 0 : (isNaN(chargesVal) ? 0 : chargesVal),
                chargesType: isEmiTxnSave ? (isOnlineEmiSave ? 'Online' : 'Cash') : (txnChargesType ? txnChargesType.value : 'Cash'),
                providerCharge: txnType.value === 'AADHAAR_PAY' ? (parseFloat(txnProviderCharge ? txnProviderCharge.value : 0) || 0) : 0,
                pages: (['PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(txnType.value)) ? (parseInt(txnQuantity.value) || 0) : 0,
                laminationSize: (txnType.value === 'LAMINATION') ? txnLaminationSize.value : '',
                note: isEmiTxnSave ? (txnNote.value.trim() || existingTxn?.note || '') : (txnType.value === 'GOLD_SIP' ? (existingTxn?.note || 'Auto Daily Deduction') : ((txnType.value === 'DAILY_EXPENSE' || txnType.value === 'CSP_SUBSCRIPTION') ? (txnExpenseType.value || (txnType.value === 'CSP_SUBSCRIPTION' ? 'CSP SUBSCRIPTION' : 'Daily Expense')) : capitalizeWords(txnNote.value.trim()))),
                remark: isEmiTxnSave ? (txnRemark ? txnRemark.value.trim() : (existingTxn?.remark || '')) : (txnRemark ? capitalizeWords(txnRemark.value.trim()) : ''),
                address: capitalizeWords(txnAddress.value.trim()),
                villageId: (!isEmiTxnSave && addressFieldContainer && !addressFieldContainer.classList.contains('hidden')) ? (txnVillageId ? txnVillageId.value.trim() : '') : (existingTxn?.villageId || ''),
                loanCompany: (txnType.value === 'LOAN_REPAYMENT' && txnLoanCompany) ? capitalizeWords(txnLoanCompany.value.trim()) : '',
                extraDetails: isEmiTxnSave ? (existingTxn?.extraDetails || '') : ((['AEPS', 'MATM', 'DEPOSIT', 'WITHDRAWAL', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'QR_WITHDRAWAL', 'AADHAAR_DEPOSIT', 'AADHAAR_PAY', 'OPEN_ACCOUNT'].includes(txnType.value)) ? txnConditional.value.trim() : ''),
                accountNumber: document.getElementById('txn-acc-number') ? document.getElementById('txn-acc-number').value.trim() : '',
                mobileNumber: document.getElementById('txn-acc-mobile') ? document.getElementById('txn-acc-mobile').value.trim() : '',
                dob: document.getElementById('txn-acc-dob') ? document.getElementById('txn-acc-dob').value : '',
                accountType: document.getElementById('txn-acc-type') ? document.getElementById('txn-acc-type').value : 'Savings',
                nomineeName: document.getElementById('txn-acc-nominee') ? capitalizeWords(document.getElementById('txn-acc-nominee').value.trim()) : '',
                idReference: document.getElementById('txn-acc-ref') ? document.getElementById('txn-acc-ref').value.trim() : '',
                chargesAccount: typeof txnChargesAccount !== 'undefined' && txnChargesAccount ? txnChargesAccount.value : '',
                depositBy: isEmiTxnSave ? (isOnlineEmiSave ? (txnDepositBy ? txnDepositBy.value : 'online(shop)') : 'Cash') : ((['ONLINE_WORK', 'DEPOSIT', 'WITHDRAWAL', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'SETTLEMENT', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT', 'PENDING_ADD', 'PENDING_REMOVE', 'AADHAAR_DEPOSIT', 'GOLD_SIP', 'CSP_WALLET_LOAD'].includes(txnType.value) || (['CUST_MONEY_IN', 'CUST_MONEY_OUT', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'JIO_TOPUP', 'DAILY_EXPENSE', 'DAMAGED_RECOVERY'].includes(txnType.value) && txnProvider && txnProvider.value === 'Online')) ? (txnDepositBy ? txnDepositBy.value : (txnType.value === 'CSP_WALLET_LOAD' ? txnProvider.value : '')) : ''),
                receivedIn: (['ONLINE_WORK', 'JIO_RECHARGE'].includes(txnType.value) && txnProvider.value === 'Online') ? (txnReceivedIn ? txnReceivedIn.value : '') : '',
                paymentApp: (['QR_WITHDRAWAL', 'ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'].includes(txnType.value)) ? txnProvider.value : '',
                provider: isEmiTxnSave ? (isOnlineEmiSave ? 'Online' : 'cash') : (txnType.value === 'CSP_SUBSCRIPTION' ? (document.getElementById('txn-csp-provider') ? document.getElementById('txn-csp-provider').value : '') : (txnType.value === 'GOLD_SIP' ? (txnDepositBy ? txnDepositBy.value : (localStorage.getItem('gold_sip_account') || 'online(shop)')) : (['PENDING_ADD', 'PENDING_REMOVE'].includes(txnType.value) ? ((txnDepositBy && txnDepositBy.value.toLowerCase() === 'cash') ? 'cash' : 'online') : ((['QR_WITHDRAWAL', 'ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'].includes(txnType.value)) ? txnQrWallet.value : (['AEPS', 'MATM', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'WITHDRAWAL', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'JIO_RECHARGE', 'JIO_TOPUP', 'ELECTRICITY_BILL', 'PAN_CARD', 'CUST_MONEY_IN', 'CUST_MONEY_OUT', 'DAILY_EXPENSE', 'SETTLEMENT', 'ONLINE_WORK', 'DAMAGED_RECOVERY', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'CSP_COMMISSION', 'AADHAAR_PAY', 'LOAN_REPAYMENT', 'OPEN_ACCOUNT'].includes(txnType.value)) ? txnProvider.value : '')))),
                remainingAmount: (['AEPS', 'MATM', 'AADHAAR_PAY'].includes(txnType.value)) ? parseFloat(txnRemaining.value || 0) : 0,
                reason: txnReason && reasonFieldContainer && !reasonFieldContainer.classList.contains('hidden') ? txnReason.value.trim() : '',

                bankName: isEmiTxnSave ? (isOnlineEmiSave ? (txnDepositBy ? txnDepositBy.value : 'online(shop)') : '') : (((['CASH_WITHDRAWAL', 'CASH_DEPOSIT'].includes(txnType.value)) ? (document.getElementById('txn-bank-select') ? document.getElementById('txn-bank-select').value.trim() : '') : ((['AEPS', 'MATM', 'SETTLEMENT', 'DEPOSIT', 'WITHDRAWAL', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'ADMIN_DEPOSIT', 'ADMIN_WITHDRAWAL', 'AADHAAR_DEPOSIT', 'AADHAAR_PAY', 'OPEN_ACCOUNT', 'PENDING_ADD', 'PENDING_REMOVE'].includes(txnType.value)) ? ((txnBank && txnBank.value.trim()) ? txnBank.value.trim() : 'General Bank') : '')).replace(/^crgb$/i, 'CGB')),
                ...emiPreservedMeta,
                ...(txnType.value === 'PENDING_REMOVE' ? {
                    originalPendingId: (txnOriginalPendingId ? txnOriginalPendingId.value.trim() : ''),
                    pendingRefId: (txnOriginalPendingId ? txnOriginalPendingId.value.trim() : ''),
                    resolved: true
                } : {}),
                ...(txnType.value === 'PENDING_ADD' ? {
                    resolved: false
                } : {}),
                ...(['PENDING_ADD', 'PENDING_REMOVE'].includes(txnType.value) ? {
                    customerName: capitalizeWords(txnNote.value.trim())
                } : {}),
                accountId: (['CASH_WITHDRAWAL', 'CASH_DEPOSIT'].includes(txnType.value)) ? (document.getElementById('txn-bank-select')?.options[document.getElementById('txn-bank-select')?.selectedIndex]?.getAttribute('data-account-id') || '') : '',
                enteredBy: (editingTxnId && existingTxn?.enteredBy) ? existingTxn.enteredBy : ((window.authGet && window.authGet('username')) || sessionStorage.getItem('username') || 'Unknown'),
                enteredRole: (editingTxnId && existingTxn?.enteredRole) ? existingTxn.enteredRole : ((((window.authGet && window.authGet('userRole')) || sessionStorage.getItem('userRole') || 'user').toLowerCase() === 'admin') ? 'admin' : 'user'),
                ...(editingTxnId ? {
                    updatedBy: (window.authGet && window.authGet('username')) || sessionStorage.getItem('username') || 'Unknown',
                    updatedRole: (((window.authGet && window.authGet('userRole')) || sessionStorage.getItem('userRole') || 'user').toLowerCase() === 'admin') ? 'admin' : 'user'
                } : {}),
                date: (editingTxnId && txnEditDate && txnEditDate.value) ? txnEditDate.value : currentSelectedDate,
                timestamp: (editingTxnId && txnEditDate && txnEditDate.value && txnEditTime && txnEditTime.value) ? { seconds: Math.floor(new Date(`${txnEditDate.value}T${txnEditTime.value}`).getTime() / 1000), nanoseconds: 0 } : (editingTxnId && editingTxnTimestamp ? editingTxnTimestamp : { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 })
            };

            // Sanitize newTxn against any undefined fields to prevent Firestore addDoc/updateDoc failures
            Object.keys(newTxn).forEach(key => {
                if (newTxn[key] === undefined) {
                    delete newTxn[key];
                }
            });

            // Generic Closing Balance validations for Online Accounts
            if (window._onlineBreakdown && window._onlineBreakdown.closing) {
                const getOnlineSub = (prov) => {
                    const l = (prov || '').toLowerCase();
                    if (l.includes('parsu')) return 'online_p1';
                    if (l.includes('shop')) return 'online_p2';
                    if (l.includes('dalai')) return 'online_p3';
                    return 'other';
                };
                let deductOnlineAccount = null;
                let deductOnlineAmount = 0;
                let pName = '';

                if (newTxn.type === 'ONLINE_WORK') {
                    deductOnlineAccount = getOnlineSub(newTxn.depositBy);
                    deductOnlineAmount = newTxn.amount;
                    pName = newTxn.depositBy || 'Online';
                } else if (['DAILY_EXPENSE', 'CUST_MONEY_OUT', 'CREDIT_GIVEN', 'SHARE_WITHDRAWN', 'JIO_TOPUP'].includes(newTxn.type) && newTxn.provider === 'Online') {
                    deductOnlineAccount = getOnlineSub(newTxn.depositBy);
                    deductOnlineAmount = newTxn.amount;
                    pName = newTxn.depositBy || 'Online';
                } else if (newTxn.type === 'CASH_WITHDRAWAL') {
                    deductOnlineAccount = getOnlineSub(newTxn.depositBy);
                    deductOnlineAmount = newTxn.amount;
                    pName = newTxn.depositBy || 'Online';
                } else if (['ELECTRICITY_BILL', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(newTxn.type)) {
                    const p = (newTxn.provider || '').toLowerCase();
                    if (p.includes('online') && !p.includes('roinet') && !p.includes('airtel') && !p.includes('spice')) {
                        const sub = getOnlineSub(newTxn.provider);
                        if (sub !== 'other') {
                            deductOnlineAccount = sub;
                            deductOnlineAmount = newTxn.amount;
                            pName = newTxn.provider || 'Online';
                        }
                    }
                } else if (['ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'].includes(newTxn.type)) {
                    deductOnlineAccount = getOnlineSub(newTxn.paymentApp || newTxn.depositBy);
                    deductOnlineAmount = newTxn.amount;
                    pName = newTxn.paymentApp || newTxn.depositBy || 'Online';
                } else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT'].includes(newTxn.type)) {
                    const p = (newTxn.provider || '').toLowerCase();
                    if (!p.includes('roinet') && !p.includes('airtel') && !p.includes('spice') && !p.includes('crgb') && !p.includes('jio') && p !== 'cash') {
                        deductOnlineAccount = getOnlineSub(newTxn.depositBy);
                        if (deductOnlineAccount !== 'other') {
                            deductOnlineAmount = newTxn.amount;
                            pName = newTxn.depositBy || 'Online';
                        }
                    }
                } else if (newTxn.type === 'GOLD_SIP') {
                    deductOnlineAccount = getOnlineSub(newTxn.depositBy || 'shop');
                    deductOnlineAmount = newTxn.amount;
                    pName = newTxn.depositBy || 'online(shop)';
                }

                if (deductOnlineAccount) {
                    let available = window._onlineBreakdown.closing[deductOnlineAccount] || 0;
                    if (existingTxn) {
                        if (existingTxn.type === 'ONLINE_WORK' && getOnlineSub(existingTxn.depositBy) === deductOnlineAccount) available += parseFloat(existingTxn.amount || 0);
                        else if (existingTxn.type === 'GOLD_SIP' && getOnlineSub(existingTxn.depositBy || 'shop') === deductOnlineAccount) available += parseFloat(existingTxn.amount || 0);
                        else if (['DAILY_EXPENSE', 'CUST_MONEY_OUT', 'CREDIT_GIVEN', 'SHARE_WITHDRAWN', 'JIO_TOPUP'].includes(existingTxn.type) && existingTxn.provider === 'Online' && getOnlineSub(existingTxn.depositBy) === deductOnlineAccount) available += parseFloat(existingTxn.amount || 0);
                        else if (existingTxn.type === 'CASH_WITHDRAWAL' && getOnlineSub(existingTxn.depositBy) === deductOnlineAccount) available += parseFloat(existingTxn.amount || 0);
                        else if (['ELECTRICITY_BILL', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(existingTxn.type)) {
                            const ep = (existingTxn.provider || '').toLowerCase();
                            if (ep.includes('online') && !ep.includes('roinet') && !ep.includes('airtel') && !ep.includes('spice')) {
                                if (getOnlineSub(existingTxn.provider) === deductOnlineAccount) available += parseFloat(existingTxn.amount || 0);
                            }
                        }
                        else if (['ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'].includes(existingTxn.type) && getOnlineSub(existingTxn.paymentApp || existingTxn.depositBy) === deductOnlineAccount) available += parseFloat(existingTxn.amount || 0);
                        else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT'].includes(existingTxn.type)) {
                            const ep = (existingTxn.provider || '').toLowerCase();
                            if (!ep.includes('roinet') && !ep.includes('airtel') && !ep.includes('spice') && !ep.includes('crgb') && !ep.includes('jio') && ep !== 'cash') {
                                if (getOnlineSub(existingTxn.depositBy) === deductOnlineAccount) available += parseFloat(existingTxn.amount || 0);
                            }
                        }
                    }
                    if (deductOnlineAmount > available) {
                        Swal.fire({
                            icon: 'error',
                            title: 'Insufficient Balance',
                            text: `Account ${pName} only has ₹ ${available.toLocaleString('en-IN')}. You cannot deduct ₹ ${deductOnlineAmount.toLocaleString('en-IN')}.`,
                            confirmButtonColor: '#7c3aed'
                        });
                        if (submitBtn) {
                            submitBtn.disabled = false;
                            submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                        }
                        return;
                    }
                }
            }

            // Generic Closing Balance validations for CSP Wallets
            {
                const getRoinetSub = (prov) => {
                    if (!prov) return null;
                    const l = String(prov).trim().toLowerCase().replace(/[\s\-_]+/g, '');
                    if (l.includes('roinet(parsu)') || l.includes('roinetparsu') || l === 'roinet1') return 'roinet_1';
                    if (l.includes('roinet(dalai)') || l.includes('roinetdalai') || l === 'roinet2') return 'roinet_2';
                    if (l.includes('airtel(parsu)') || l.includes('airtelparsu') || l === 'airtel1') return 'airtel_1';
                    if (l.includes('airtel(dalai)') || l.includes('airteldalai') || l === 'airtel2') return 'airtel_2';
                    if (l.includes('spicemoney') || l.includes('spice')) return 'spicemoney';
                    if (l.includes('airtel')) return 'airtel_1';
                    if (l.includes('roinet')) return 'roinet_1';
                    return null;
                };

                let deductRoinetAccount = null;
                let deductRoinetAmount = 0;
                let pName = '';

                if (['CSP_SUBSCRIPTION', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'OPEN_ACCOUNT', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(newTxn.type)) {
                    const sub = getRoinetSub(newTxn.provider);
                    if (sub) {
                        deductRoinetAccount = sub;
                        deductRoinetAmount = newTxn.amount;
                        pName = newTxn.provider;
                    }
                }

                if (deductRoinetAccount) {
                    let available = 0;
                    if (window._roinetBreakdown && window._roinetBreakdown.closing && window._roinetBreakdown.closing[deductRoinetAccount] !== undefined) {
                        available = window._roinetBreakdown.closing[deductRoinetAccount];
                    } else {
                        if (deductRoinetAccount === 'roinet_1') available = currentAvailableRoinet1;
                        else if (deductRoinetAccount === 'roinet_2') available = currentAvailableRoinet2;
                        else if (deductRoinetAccount === 'airtel_1') available = currentAvailableAirtel1;
                        else if (deductRoinetAccount === 'airtel_2') available = currentAvailableAirtel2;
                        else if (deductRoinetAccount === 'spicemoney') available = currentAvailableSpiceMoney;
                    }

                    if (existingTxn) {
                        const epSub = getRoinetSub(existingTxn.provider);
                        if (epSub === deductRoinetAccount && ['CSP_SUBSCRIPTION', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'OPEN_ACCOUNT', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(existingTxn.type)) {
                            available += parseFloat(existingTxn.amount || 0);
                        }
                    }
                    if (deductRoinetAmount > available) {
                        Swal.fire({
                            icon: 'error',
                            title: 'Insufficient CSP Balance',
                            text: `Account ${pName} only has ₹ ${available.toLocaleString('en-IN')}. You cannot deduct ₹ ${deductRoinetAmount.toLocaleString('en-IN')}.`,
                            confirmButtonColor: '#7c3aed'
                        });
                        if (submitBtn) {
                            submitBtn.disabled = false;
                            submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                        }
                        return;
                    }
                }
            }

            // Generic Closing Balance validations for CGB BC Accounts
            {
                const getCgbSub = (prov) => {
                    if (!prov) return null;
                    const l = String(prov).trim().toLowerCase().replace(/[\s\-_]+/g, '');
                    if (l.includes('dalai') || l.includes('cgb2') || l.includes('crgb2')) return 'cgb_2';
                    if (l.includes('parsu') || l.includes('cgb1') || l.includes('crgb1')) return 'cgb_1';
                    if (l.includes('cgb') || l.includes('crgb')) return 'cgb_1';
                    return null;
                };

                let deductCgbAccount = null;
                let deductCgbAmount = 0;
                let pNameCgb = '';

                if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'OPEN_ACCOUNT', 'CSP_SUBSCRIPTION', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(newTxn.type)) {
                    const p = (newTxn.provider || '').toLowerCase();
                    if (p.includes('crgb') || p.includes('cgb')) {
                        deductCgbAccount = getCgbSub(newTxn.provider);
                        deductCgbAmount = newTxn.amount;
                        pNameCgb = newTxn.provider;
                    }
                }

                if (deductCgbAccount) {
                    let available = 0;
                    if (window._cgbBreakdown && window._cgbBreakdown.closing && window._cgbBreakdown.closing[deductCgbAccount] !== undefined) {
                        available = window._cgbBreakdown.closing[deductCgbAccount];
                    } else {
                        if (deductCgbAccount === 'cgb_1') available = currentAvailableCgb1;
                        else if (deductCgbAccount === 'cgb_2') available = currentAvailableCgb2;
                        else available = currentAvailableCrgb;
                    }

                    if (existingTxn) {
                        const ep = (existingTxn.provider || '').toLowerCase();
                        if ((ep.includes('crgb') || ep.includes('cgb')) && ['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'OPEN_ACCOUNT', 'CSP_SUBSCRIPTION', 'DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(existingTxn.type)) {
                            if (getCgbSub(existingTxn.provider) === deductCgbAccount) {
                                available += parseFloat(existingTxn.amount || 0);
                            }
                        }
                    }
                    if (deductCgbAmount > available) {
                        Swal.fire({
                            icon: 'error',
                            title: 'Insufficient CGB BC Balance',
                            text: `Account ${pNameCgb} only has ₹ ${available.toLocaleString('en-IN')}. You cannot deduct ₹ ${deductCgbAmount.toLocaleString('en-IN')}.`,
                            confirmButtonColor: '#7c3aed'
                        });
                        if (submitBtn) {
                            submitBtn.disabled = false;
                            submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                        }
                        return;
                    }
                }
            }


            // --- Summary Confirmation Popup for specific types ---
            if (['AEPS', 'MATM', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'AADHAAR_PAY'].includes(newTxn.type)) {
                const formatAmt = (amt) => '₹ ' + parseFloat(amt).toLocaleString('en-IN', { minimumFractionDigits: 2 });
                const formattedAmount = formatAmt(newTxn.amount);
                
                let providerIcon = 'account_balance_wallet';
                let providerColor = 'text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700';
                if (newTxn.provider) {
                    const prov = newTxn.provider.toUpperCase();
                    if (prov.includes('ROINET')) { providerIcon = 'signal_cellular_alt'; providerColor = 'text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-900/30 border-indigo-200 dark:border-indigo-800/50'; }
                    else if (prov.includes('AIRTEL')) { providerIcon = 'cell_tower'; providerColor = 'text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-900/30 border-rose-200 dark:border-rose-800/50'; }
                    else if (prov.includes('SPICE')) { providerIcon = 'local_fire_department'; providerColor = 'text-orange-600 dark:text-orange-400 bg-orange-50 dark:bg-orange-900/30 border-orange-200 dark:border-orange-800/50'; }
                    else if (prov.includes('RELIPAY')) { providerIcon = 'bolt'; providerColor = 'text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30 border-blue-200 dark:border-blue-800/50'; }
                    else { providerColor = 'text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-600'; }
                }

                const providerHtml = newTxn.provider ? `
                    <div class="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-primary/15 px-2.5 py-1.5 min-w-0">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Service Provider</div>
                        <div class="mt-0.5 flex">
                            <span class="text-[11px] font-black ${providerColor} px-1.5 py-0.5 rounded-md border inline-flex items-center gap-1 truncate max-w-full">
                                <span class="material-symbols-outlined text-[13px] shrink-0">${providerIcon}</span>
                                <span class="truncate">${newTxn.provider.toUpperCase()}</span>
                            </span>
                        </div>
                    </div>
                ` : '';

                const remainingHtml = newTxn.remainingAmount ? `
                    <div class="rounded-xl bg-amber-50/70 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/40 px-2.5 py-1.5 min-w-0">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-amber-600/80 dark:text-amber-400/80">Remaining Amt</div>
                        <div class="text-xs font-black text-amber-700 dark:text-amber-400 mt-0.5 truncate">
                            ₹ ${parseFloat(newTxn.remainingAmount).toLocaleString('en-IN')} Remaining
                        </div>
                    </div>
                ` : '';

                const result = await Swal.fire({
                    width: '430px',
                    padding: '1rem',
                    html: `
                        <style>
                            div.swal2-actions {
                                flex-direction: row !important;
                                flex-wrap: nowrap !important;
                                width: 100% !important;
                                padding: 0 !important;
                                box-sizing: border-box !important;
                                gap: 0.625rem !important;
                                margin-top: 0.875rem !important;
                            }
                            div.swal2-actions button {
                                flex: 1 1 0% !important;
                                margin: 0 !important;
                                width: 100% !important;
                                white-space: nowrap !important;
                                padding: 0.6rem 0.5rem !important;
                                font-size: 0.875rem !important;
                                line-height: 1.2 !important;
                                min-height: 40px !important;
                                height: auto !important;
                                border-radius: 0.75rem !important;
                            }
                            div.swal2-actions button span.material-symbols-outlined {
                                font-size: 17px !important;
                            }
                            .swal2-popup.attractive-popup {
                                border-radius: 20px !important;
                                padding: 1rem 1.1rem !important;
                                max-width: 94vw !important;
                            }
                            .swal2-html-container {
                                margin: 0 !important;
                                overflow: visible !important;
                            }
                        </style>
                        <div class="border-b border-slate-200/80 dark:border-slate-700/60 pb-2.5 mb-2.5 flex items-center justify-between gap-2">
                            <div class="flex items-center gap-2 text-lg font-black text-slate-800 dark:text-white tracking-tight">
                                <span class="material-symbols-outlined text-indigo-500 dark:text-indigo-400 text-2xl">receipt_long</span>
                                <span>Confirm Entry</span>
                            </div>
                            <span class="text-[11px] font-black text-primary dark:text-indigo-300 bg-primary/10 dark:bg-primary/25 border border-primary/25 px-2.5 py-0.5 rounded-lg tracking-wider uppercase shrink-0">${newTxn.type}</span>
                        </div>
                        <div class="grid grid-cols-2 gap-2 text-left">
                            <div class="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-primary/15 px-2.5 py-1.5 min-w-0">
                                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Customer Name</div>
                                <div class="text-[13px] font-bold text-slate-800 dark:text-slate-100 truncate mt-0.5">${newTxn.note || 'N/A'}</div>
                            </div>
                            ${newTxn.type === 'LOAN_REPAYMENT' ? `
                            <div class="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-primary/15 px-2.5 py-1.5 min-w-0">
                                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Loan Company</div>
                                <div class="text-[13px] font-bold text-slate-800 dark:text-slate-100 truncate mt-0.5">${newTxn.loanCompany || 'N/A'}</div>
                            </div>
                            <div class="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-primary/15 px-2.5 py-1.5 min-w-0">
                                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Address</div>
                                <div class="text-[13px] font-bold text-slate-800 dark:text-slate-100 truncate mt-0.5">${newTxn.address || 'N/A'}</div>
                            </div>` : `
                            <div class="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-primary/15 px-2.5 py-1.5 min-w-0">
                                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Aadhaar / Account</div>
                                <div class="text-[13px] font-mono font-bold text-slate-800 dark:text-slate-200 truncate mt-0.5">${newTxn.extraDetails || 'N/A'}</div>
                            </div>`}
                            <div class="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-primary/15 px-2.5 py-1.5 min-w-0 ${!newTxn.provider ? 'col-span-2' : ''}">
                                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Bank / Provider</div>
                                <div class="text-[13px] font-bold text-slate-800 dark:text-slate-100 truncate mt-0.5">${newTxn.bankName || newTxn.depositBy || newTxn.receivedIn || 'N/A'}</div>
                            </div>
                            ${providerHtml}
                            <div class="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-primary/15 px-2.5 py-1.5 min-w-0 ${!newTxn.remainingAmount && !(newTxn.type === 'AADHAAR_PAY' && newTxn.providerCharge > 0) ? 'col-span-2 flex items-center justify-between' : ''}">
                                <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                    Charges ${newTxn.charges > 0 ? `<span class="text-slate-500">(${newTxn.chargesType === 'Online' ? `Online · ${newTxn.chargesAccount || newTxn.depositBy || newTxn.receivedIn || 'N/A'}` : 'Cash'})</span>` : ''}
                                </div>
                                <div class="text-[13px] font-black ${newTxn.charges > 0 ? 'text-rose-500 dark:text-rose-400' : 'text-slate-800 dark:text-slate-200'} mt-0.5">₹ ${parseFloat(newTxn.charges || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
                            </div>
                            ${newTxn.type === 'AADHAAR_PAY' && newTxn.providerCharge > 0 ? `
                            <div class="rounded-xl bg-rose-50/70 dark:bg-rose-900/20 border border-rose-200 dark:border-rose-700/40 px-2.5 py-1.5 min-w-0">
                                <div class="text-[10px] font-bold uppercase tracking-wider text-rose-500">Provider Charge</div>
                                <div class="text-[13px] font-black text-rose-500 dark:text-rose-400 mt-0.5">₹ ${parseFloat(newTxn.providerCharge || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</div>
                            </div>` : ''}
                            ${remainingHtml}
                        </div>
                        <div class="flex justify-between items-center bg-gradient-to-r from-primary/10 to-primary/20 dark:from-indigo-600/35 dark:to-purple-600/20 py-2.5 px-3.5 rounded-xl border border-primary/30 dark:border-indigo-500/50 shadow-sm mt-2.5">
                            <span class="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 whitespace-nowrap">Net Amount</span>
                            <span class="text-xl font-black text-primary dark:text-indigo-300 whitespace-nowrap">${formattedAmount}</span>
                        </div>
                    `,
                    showCancelButton: true,
                    confirmButtonText: '<span class="material-symbols-outlined align-middle text-[20px] mr-1.5">check_circle</span> Confirm & Save',
                    cancelButtonText: '<span class="material-symbols-outlined align-middle text-[20px] mr-1.5">edit</span> Edit',
                    confirmButtonColor: '#7c3aed',
                    cancelButtonColor: '#64748b',
                    reverseButtons: true,
                    allowOutsideClick: false,
                    allowEscapeKey: false,
                    showClass: {
                        popup: 'animate__animated animate__fadeInUp animate__faster'
                    },
                    hideClass: {
                        popup: 'animate__animated animate__fadeOutDown animate__faster'
                    },
                    customClass: {
                        popup: 'attractive-popup shadow-2xl border border-slate-100 dark:border-slate-800 dark:bg-slate-900',
                        confirmButton: 'font-bold transition-transform hover:scale-[1.02] active:scale-95 shadow-md shadow-indigo-500/30',
                        cancelButton: 'font-bold transition-transform hover:scale-[1.02] active:scale-95 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white',
                    }
                });

                if (!result.isConfirmed) {
                    if (submitBtn) {
                        submitBtn.disabled = false;
                        submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
                    }
                    return; // Abort save
                }
                
                if (submitBtn) {
                    submitBtn.disabled = true;
                    submitBtn.innerHTML = '<span class="material-symbols-outlined animate-spin">sync</span> Saving...';
                }
            }
            // --- End Summary Confirmation Popup ---

            console.log('Attempting to ' + (editingTxnId ? 'update' : 'add') + ' doc in Firestore:', newTxn);
            const txnCollection = collection(db, 'daily_transactions');

            if (editingTxnId) {
                await updateDoc(doc(db, 'daily_transactions', editingTxnId), newTxn);
                console.log('Update Success!');
                await syncCreditFromDailyTxn(newTxn, editingTxnId, false);
                await syncBankWithdrawalFromDailyTxn(newTxn, editingTxnId, false);
                await syncAccountFromDailyTxn(newTxn, editingTxnId, false);
                await syncDepositCustomerFromDailyTxn(newTxn);
                if (['EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'].includes(newTxn.type)) {
                    try {
                        const emiMod = await import('./emi-db.js?v=196');
                        await emiMod.syncEmiFromDailyTxn(newTxn, editingTxnId, 'UPDATE', existingTxn);
                        showTxnToast('Daily Txn & Manage EMI updated seamlessly', 'SUCCESS');
                    } catch (emiErr) {
                        console.error('[DailyTxn] EMI update sync failed:', emiErr);
                        showTxnToast('Daily Txn saved, EMI sync error: ' + (emiErr.message || 'Check Manage EMI'), 'ERROR', true);
                    }
                }
            } else {
                const docRef = await addDoc(txnCollection, newTxn);
                console.log('Add Success! ID:', docRef.id);
                await syncCreditFromDailyTxn(newTxn, docRef.id, false);
                await syncBankWithdrawalFromDailyTxn(newTxn, docRef.id, false);
                await syncAccountFromDailyTxn(newTxn, docRef.id, false);
                await syncDepositCustomerFromDailyTxn(newTxn);
            }

            // If this is PENDING_REMOVE and has an originalPendingId, mark original doc resolved only when full balance is cleared
            if (newTxn.type === 'PENDING_REMOVE' && newTxn.originalPendingId) {
                try {
                    const activeMatch = _activePendingList.find(p => p.id === newTxn.originalPendingId);
                    const remBefore = activeMatch ? parseFloat(activeMatch.amount || 0) : parseFloat(newTxn.amount || 0);
                    const isFullClear = parseFloat(newTxn.amount || 0) >= remBefore - 0.01;
                    await updateDoc(doc(db, 'daily_transactions', newTxn.originalPendingId), {
                        resolved: isFullClear,
                        resolvedDate: isFullClear ? newTxn.date : null,
                        resolvedAccount: isFullClear ? newTxn.depositBy : null,
                        resolutionType: isFullClear ? 'Daily Txn Settlement' : 'Partial Settlement',
                        resolutionRemarks: newTxn.remark || (isFullClear ? 'Cleared via Daily Txn' : 'Partially cleared via Daily Txn')
                    });
                    console.log(`[DailyTxn] Updated original pending ${newTxn.originalPendingId} resolved=${isFullClear}`);
                } catch(err) {
                    console.error(`[DailyTxn] Failed to update original pending ${newTxn.originalPendingId}:`, err);
                }
            }

            if (['CREDIT_GIVEN', 'CREDIT_RECEIVED'].includes(newTxn.type)) {
                populateCreditCustomerDropdown(true);
            }
            resetFormState();
        } catch (err) {
            console.error('CRITICAL ERROR during save:', err);
            alert('Failed to save: ' + err.message);
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<span class="material-symbols-outlined">add_circle</span> Save Transaction';
            }
            setTimeout(() => { if (txnType) txnType.focus(); }, 10);
        }
    };

    // Setup Custom Keyboard TAB Navigation & Focus Trap strictly for Daily Txn Form
    function setupDailyTxnFocusTrap() {
        if (!form) return;
        
        if (window._dailyTxnFocusTrapHandler) {
            document.removeEventListener('keydown', window._dailyTxnFocusTrapHandler, true);
        }

        window._dailyTxnFocusTrapHandler = (e) => {
            const currentForm = document.getElementById('daily-txn-form');
            if (!currentForm) return;

            const villageModal = document.getElementById('village-master-modal');
            const isVillageModalOpen = villageModal && !villageModal.classList.contains('hidden');
            const calcDrawer = document.getElementById('daily-calc-drawer');
            const isCalcDrawerOpen = calcDrawer && !calcDrawer.classList.contains('hidden');
            const isSwalOpen = Boolean(document.querySelector('.swal2-container'));
            if (isVillageModalOpen || isCalcDrawerOpen || isSwalOpen) return;

            if (e.key === 'Tab') {
                e.preventDefault(); // Completely prevent default browser TAB behavior

                const focusableQuery = 'input:not([disabled]), select:not([disabled]), button:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
                const elements = Array.from(currentForm.querySelectorAll(focusableQuery))
                    .filter(el => el.tabIndex >= 0 && el.offsetParent !== null && !el.closest('.hidden'));

                if (elements.length === 0) return;

                // Sort primarily by container's flex order if set, then tabindex
                elements.sort((a, b) => {
                    const containerA = a.closest('[style*="order"], .order-last');
                    const containerB = b.closest('[style*="order"], .order-last');
                    let orderA = 0;
                    if (containerA) {
                        orderA = containerA.classList.contains('order-last') ? 9999 : (parseInt(containerA.style.order) || 0);
                    }
                    let orderB = 0;
                    if (containerB) {
                        orderB = containerB.classList.contains('order-last') ? 9999 : (parseInt(containerB.style.order) || 0);
                    }

                    if (orderA !== orderB) {
                        return orderA - orderB;
                    }

                    const tA = a.tabIndex > 0 ? a.tabIndex : 999;
                    const tB = b.tabIndex > 0 ? b.tabIndex : 999;
                    return tA - tB;
                });

                const currentIndex = elements.indexOf(document.activeElement);

                if (e.shiftKey) {
                    if (currentIndex <= 0) {
                        elements[elements.length - 1].focus();
                    } else {
                        elements[currentIndex - 1].focus();
                    }
                } else {
                    if (currentIndex === -1 || currentIndex >= elements.length - 1) {
                        elements[0].focus();
                    } else {
                        elements[currentIndex + 1].focus();
                    }
                }
            }
        };

        document.addEventListener('keydown', window._dailyTxnFocusTrapHandler, true);
    }
    setupDailyTxnFocusTrap();


    let _dailyBalRenderSeq = 0;

    const updateDailyBalances = async (date, txns = [], balOpts = {}) => {
        const renderSeq = ++_dailyBalRenderSeq;
        const ids = ['cash', 'online', 'roinet', 'jio', 'crgb', 'pending', 'expense', 'damaged', 'credit-ledger', 'cust-deposit', 'capital', 'withdrawal'];
        if (!document.getElementById('summary-cash-balance')) return;

        try {
            // CORRECT: Always look back from the PREVIOUS day for the opening balance
            // Never use the same day's entry, as that would be today's state, not yesterday's closing
            const normDate = (dStr) => {
                if (!dStr) return 0;
                if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                    const [y, m, d] = dStr.split('-').map(Number);
                    return new Date(y, m - 1, d).getTime();
                }
                const parsed = new Date(dStr);
                return isNaN(parsed) ? 0 : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
            };
            const selectedTime = normDate(date);
            const allEntries = [...(window._entriesCache || [])];

            let entryData = {};

            if (allEntries.length > 0) {
                // Sort descending and find most recent entry BEFORE today
                allEntries.sort((a, b) => normDate(b.date) - normDate(a.date));
                const prevEntry = allEntries.find(e => normDate(e.date) < selectedTime);
                if (prevEntry) {
                    entryData = prevEntry;
                    console.log(`[Lookback] updateDailyBalances: found ${prevEntry.date} for ${date}`);
                }
            }

            // Fallback: Direct Firestore query if cache is empty
            if (!entryData.date) {
                const [y, m, d] = date.split('-').map(Number);
                let lbDate = new Date(y, m - 1, d);
                const entriesRef = collection(db, "entries");
                for (let i = 0; i < 7; i++) {
                    lbDate.setDate(lbDate.getDate() - 1);
                    const lbStr = lbDate.getFullYear() + '-' + String(lbDate.getMonth() + 1).padStart(2, '0') + '-' + String(lbDate.getDate()).padStart(2, '0');
                    const lbQueries = getPossibleDateFormats(lbStr);
                    const lbSnap = await getDocs(query(entriesRef, where("date", "in", lbQueries)));
                    if (!lbSnap.empty) {
                        entryData = lbSnap.docs[0].data();
                        console.log(`[Lookback] updateDailyBalances fallback: found ${lbStr} for ${date}`);
                        break;
                    }
                }
            }
            const details = entryData.details || {};
            if (renderSeq !== _dailyBalRenderSeq) return;

            const getOnlineDest = (prov) => {
                const lower = (prov || '').toLowerCase();
                if (lower.includes('parsu')) return 'online_p1';
                if (lower.includes('shop')) return 'online_p2';
                if (lower.includes('dalai')) return 'online_p3';
                return 'other';
            };

            // Adjust opening balances by subtracting yesterday's share withdrawals starting from June 30, 2026
            let yesterdayWithdrawalCash = 0;
            let yesterdayWithdrawalsOnline = 0;
            const yesterdaySubWithdrawals = {};

            const isFromJune30_2026 = selectedTime >= new Date('2026-06-30').getTime();

            if (isFromJune30_2026 && entryData && entryData.date) {
                const dateQueriesYestTxn = getPossibleDateFormats(entryData.date);
                const qYestTxn = query(collection(db, "daily_transactions"), where("date", "in", dateQueriesYestTxn));
                const yestTxnSnap = await getDocs(qYestTxn);
                yestTxnSnap.forEach(doc => {
                    const t = doc.data();
                    if (t.type === 'SHARE_WITHDRAWN') {
                        const amt = parseFloat(t.amount || 0);
                        if ((t.provider || '').trim().toLowerCase() === 'cash') {
                            yesterdayWithdrawalCash += amt;
                        } else {
                            yesterdayWithdrawalsOnline += amt;
                            const dest = getOnlineDest(t.depositBy);
                            yesterdaySubWithdrawals[dest] = (yesterdaySubWithdrawals[dest] || 0) + amt;
                        }
                    }
                });
            }

            const balances = {
                cash: 0,
                online: 0,
                roinet: 0,
                crgb: 0,
                jio: 0,
                pending: 0,
                expense: 0,
                damaged: 0,
                'credit-ledger': 0,
                'cust-deposit': 0,
                capital: 0,
                withdrawal: 0
            };

            const opValues = {
                cash: parseFloat(details.cash || 0) - yesterdayWithdrawalCash,
                online: parseFloat(details.online || 0) - yesterdayWithdrawalsOnline,
                roinet: details.roinet || 0,
                jio: details.jio || 0,
                crgb: details.go2sms || details.crgb_bc || 0,
                pending: balOpts.isDateRange ? parseFloat(details.pending || 0) : await computeLiveDailyPendingOpening(date, details),
                expense: 0,
                damaged: details.damages || 0,
                'credit-ledger': details.credit || 0,
                'cust-deposit': details.deposit || 0,
                capital: details.capital || entryData.capital || 0,
                withdrawal: details.withdrawal || entryData.withdrawal || 0,
                // Sub-account opening balances
                roinet_1: Number(details.roinet_1 || 0),
                roinet_2: Number(details.roinet_2 || 0),
                airtel_1: Number(details.airtel_1 || 0),
                airtel_2: Number(details.airtel_2 || 0),
                spicemoney: Number(details.spicemoney || 0),
                online_p1: Number(details.online_p1 || 0) - (yesterdaySubWithdrawals['online_p1'] || 0),
                online_p2: Number(details.online_p2 || 0) - (yesterdaySubWithdrawals['online_p2'] || 0),
                online_p3: Number(details.online_p3 || 0) - (yesterdaySubWithdrawals['online_p3'] || 0),
                other: Number(details.other || 0) - (yesterdaySubWithdrawals['other'] || 0)
            };

            // Per-provider roinet breakdown tracking - DELTA only (0-seeded)
            // Opening is added separately when computing closing (see _roinetBreakdown.closing)
            const roinetBreakdown = { roinet_1: 0, roinet_2: 0, airtel_1: 0, airtel_2: 0, spicemoney: 0 };
            
            // Per-provider online breakdown tracking - DELTA only (0-seeded)
            // Opening is added separately when computing closing (see _onlineBreakdown.closing)
            const onlineBreakdown = { online_p1: 0, online_p2: 0, online_p3: 0, other: 0 };

            // Helper: map provider string to sub-account key
            const getSubAccountKey = (prov) => {
                if (!prov) return null;
                const p = String(prov).trim().toLowerCase().replace(/[\s\-_]+/g, '');
                if (p.includes('roinet(parsu)') || p.includes('roinetparsu') || p === 'roinet1') return 'roinet_1';
                if (p.includes('roinet(dalai)') || p.includes('roinetdalai') || p === 'roinet2') return 'roinet_2';
                if (p.includes('airtel(parsu)') || p.includes('airtelparsu') || p === 'airtel1') return 'airtel_1';
                if (p.includes('airtel(dalai)') || p.includes('airteldalai') || p === 'airtel2') return 'airtel_2';
                if (p.includes('spicemoney') || p.includes('spice')) return 'spicemoney';
                // Fallback: generic roinet/airtel -> default to _1
                if (p.includes('airtel')) return 'airtel_1';
                if (p.includes('roinet')) return 'roinet_1';
                return null;
            };
            const updateRoinetDelta = (prov, val) => {
                const key = getSubAccountKey(prov);
                if (key) {
                    roinetBreakdown[key] += val;
                }
            };
            const opCgb1 = parseFloat(details.cgb_1 || details.crgb_1 || 0);
            const opCgb2 = parseFloat(details.cgb_2 || details.crgb_2 || 0);
            const totalSplitCgb = opCgb1 + opCgb2;
            const cgbOpeningFallback = parseFloat(opValues.crgb || 0);
            const opCgbFinal1 = totalSplitCgb > 0 ? opCgb1 : cgbOpeningFallback;
            const opCgbFinal2 = opCgb2;

            const getCgbSubAccountKey = (prov) => {
                if (!prov) return null;
                const p = String(prov).trim().toLowerCase().replace(/[\s\-_()]+/g, '');
                if (p.includes('dalai') || p.includes('cgb2') || p.includes('crgb2')) return 'cgb_2';
                if (p.includes('parsu') || p.includes('cgb1') || p.includes('crgb1')) return 'cgb_1';
                if (p.includes('crgb') || p.includes('cgb')) return 'cgb_1';
                return 'cgb_1';
            };
            const cgbBreakdown = { cgb_1: 0, cgb_2: 0 };
            const updateCgbDelta = (prov, val) => {
                const key = getCgbSubAccountKey(prov) || 'cgb_1';
                if (key) {
                    cgbBreakdown[key] += val;
                }
            };
            const lastCgbChanges = { cgb_1: 0, cgb_2: 0, total: 0, mostRecent: null };


            const lastChanges = {
                cash: 0, online: 0, roinet: 0, crgb: 0, jio: 0,
                pending: 0, expense: 0, damaged: 0, 'credit-ledger': 0, 'cust-deposit': 0
            };
            const lastRoinetChanges = { roinet_1: 0, roinet_2: 0, airtel_1: 0, airtel_2: 0, spicemoney: 0, total: 0, mostRecent: null };
            const lastOnlineChanges = { online_p1: 0, online_p2: 0, online_p3: 0, other: 0, total: 0, mostRecent: null };

            const expenseBreakdown = {};
            const custDepositBreakdown = {};

            // ID Specific breakdown for validation, Modal & Sub-account Ledger
            const opRoinet1 = parseFloat(details.roinet_1 || 0);
            const opRoinet2 = parseFloat(details.roinet_2 || 0);
            const opAirtel1 = parseFloat(details.airtel_1 || 0);
            const opAirtel2 = parseFloat(details.airtel_2 || 0);
            const opSpiceMoney = parseFloat(details.spicemoney || 0);
            const opRoinet = opRoinet1 + opRoinet2;
            const opAirtel = opAirtel1 + opAirtel2;
            const totalSplitOpening = opRoinet + opAirtel + opSpiceMoney;
            const roinetOpeningFallback = totalSplitOpening > 0 ? totalSplitOpening : parseFloat(opValues.roinet || 0);

            // Ensure chronological order (date ASC, then timestamp ASC) for multi-day & single-day running/closing tracking
            const sortedTxns = [...txns].sort((a, b) => {
                const dA = String(a.date || '');
                const dB = String(b.date || '');
                if (dA !== dB) return dA.localeCompare(dB);
                return (a.timestamp?.seconds || 0) - (b.timestamp?.seconds || 0);
            });

            sortedTxns.forEach(t => {
                const amt = parseFloat(t.amount || 0);
                const chg = parseFloat(t.charges || 0);
                const provider = (t.provider || "").trim().toLowerCase();

                const prevBals = { ...balances };
                const prevOnlineBreakdown = { ...onlineBreakdown };
                const prevRoinetBreakdown = { ...roinetBreakdown };
                const prevCgbBreakdown = { ...cgbBreakdown };

                if (['CSP_COMMISSION', 'CSP_SUBSCRIPTION'].includes(t.type)) {
                    // Commission/Subscription: wallet only, skip global cash/online charge update
                } else {
                    if (t.chargesType === 'Online') {
                        balances.online += chg;
                        const dest = getOnlineDest(t.chargesAccount || t.receivedIn || t.depositBy || provider);
                        onlineBreakdown[dest] += chg;
                    }
                    else balances.cash += chg;
                }

                if (['AEPS', 'MATM', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'ADMIN_WITHDRAWAL'].includes(t.type)) {
                    balances.cash -= amt;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet += amt;
                        updateRoinetDelta(provider, amt);
                    }
                    else if (provider.includes('crgb') || provider.includes('cgb')) { balances.crgb += amt; updateCgbDelta(t.provider, amt); }
                    else if (provider.includes('jio')) balances.jio += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] += amt;
                    }
                } else if (t.type === 'AADHAAR_PAY') {
                    const provCharge = parseFloat(t.providerCharge || 0);
                    balances.cash -= amt;
                    const walletCredit = amt - provCharge;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet += walletCredit;
                        updateRoinetDelta(provider, walletCredit);
                    }
                    else if (provider.includes('crgb') || provider.includes('cgb')) { balances.crgb += walletCredit; updateCgbDelta(t.provider, walletCredit); }
                    else if (provider.includes('jio')) balances.jio += walletCredit;
                    else {
                        balances.online += walletCredit;
                        onlineBreakdown[getOnlineDest(t.depositBy)] += walletCredit;
                    }
                    if (provCharge > 0) {
                        balances.expense += provCharge;
                        expenseBreakdown['Aadhaar Pay Charges'] = (expenseBreakdown['Aadhaar Pay Charges'] || 0) + provCharge;
                    }
                } else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'ADMIN_DEPOSIT'].includes(t.type)) {
                    balances.cash += amt;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet -= amt;
                        updateRoinetDelta(provider, -amt);
                    }
                    else if (provider.includes('crgb') || provider.includes('cgb')) { balances.crgb -= amt; updateCgbDelta(t.provider, -amt); }
                    else if (provider.includes('jio')) balances.jio -= amt;
                    else {
                        balances.online -= amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    }
                } else if (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(t.type)) {
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet -= amt;
                        updateRoinetDelta(provider, -amt);
                    } else if (provider.includes('crgb') || provider.includes('cgb')) {
                        balances.crgb -= amt;
                        updateCgbDelta(t.provider, -amt);
                    } else {
                        balances.online -= amt;
                        if (provider.toLowerCase().includes('online')) {
                            onlineBreakdown[getOnlineDest(provider)] -= amt;
                        }
                    }

                    if (t.chargesType === 'Online') {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.chargesAccount || t.depositBy)] += amt;
                    }
                    else balances.cash += amt;
                } else if (t.type === 'OPEN_ACCOUNT') {
                    if (provider.includes('airtel') || provider.includes('roinet') || provider.includes('spicemoney')) {
                        balances.roinet -= amt;
                        updateRoinetDelta(provider, -amt);
                        if (t.chargesType === 'Online') {
                            balances.online += amt;
                            onlineBreakdown[getOnlineDest(t.chargesAccount || t.depositBy)] += amt;
                        } else {
                            balances.cash += amt;
                        }
                    } else if (provider.includes('crgb') || provider.includes('cgb')) {
                        if (amt > 0) {
                            if (t.chargesType === 'Online') {
                                balances.online += amt;
                                onlineBreakdown[getOnlineDest(t.chargesAccount || t.depositBy)] += amt;
                            } else {
                                balances.cash += amt;
                            }
                        }
                    }
                } else if (t.type === 'JIO_RECHARGE') {
                    balances.jio -= amt;
                    if (provider === 'cash') balances.cash += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.receivedIn || t.depositBy)] += amt;
                    }
                } else if (t.type === 'JIO_TOPUP') {
                    balances.jio += (amt + chg);
                    balances.online -= amt;
                    onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    if (t.chargesType === 'Online') {
                        balances.online -= chg;
                        onlineBreakdown[getOnlineDest(t.chargesAccount || t.depositBy)] -= chg;
                    }
                    else balances.cash -= chg;
                } else if (['CSP_COMMISSION'].includes(t.type)) {
                    if (provider.includes('crgb') || provider.includes('cgb')) {
                        balances.crgb += chg;
                        updateCgbDelta(t.provider, chg);
                    } else if (provider.includes('jio')) {
                        balances.jio += chg;
                    } else {
                        balances.roinet += chg;
                        updateRoinetDelta(provider, chg);
                    }
                } else if (t.type === 'GOLD_SIP') {
                    balances.online -= amt;
                    balances.expense += amt;
                    expenseBreakdown['GOLD SIP'] = (expenseBreakdown['GOLD SIP'] || 0) + amt;
                    onlineBreakdown[getOnlineDest(t.depositBy || 'shop')] -= amt;
                } else if (t.type === 'CREDIT_GIVEN') {
                    if (provider === 'cash') balances.cash -= amt;
                    else {
                        balances.online -= amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    }
                    balances['credit-ledger'] += amt;
                } else if (t.type === 'CREDIT_RECEIVED') {
                    if (provider === 'cash') balances.cash += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] += amt;
                    }
                    balances['credit-ledger'] -= amt;
                } else if (t.type === 'CUST_MONEY_IN') {
                    if (provider === 'cash') balances.cash += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] += amt;
                    }
                    balances['cust-deposit'] += amt;
                    const nameIn = (t.note || 'Unknown').trim();
                    if (!custDepositBreakdown[nameIn]) custDepositBreakdown[nameIn] = { in: 0, out: 0 };
                    custDepositBreakdown[nameIn].in += amt;
                } else if (t.type === 'CUST_MONEY_OUT') {
                    if (provider === 'cash') balances.cash -= amt;
                    else {
                        balances.online -= amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    }
                    balances['cust-deposit'] -= amt;
                    const nameOut = (t.note || 'Unknown').trim();
                    if (!custDepositBreakdown[nameOut]) custDepositBreakdown[nameOut] = { in: 0, out: 0 };
                    custDepositBreakdown[nameOut].out += amt;
                } else if (t.type === 'DAILY_EXPENSE') {
                    if (provider === 'cash') balances.cash -= amt;
                    else {
                        balances.online -= amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    }
                    balances.expense += amt;
                    const expCat = (t.note || 'Daily Expense').trim() || 'Daily Expense';
                    expenseBreakdown[expCat] = (expenseBreakdown[expCat] || 0) + amt;
                } else if (t.type === 'CSP_SUBSCRIPTION') {
                    // Deduct from the specific CSP wallet (sub-account)
                    const cspProv = provider; // already lowercased
                    if (cspProv.includes('roinet') || cspProv.includes('airtel') || cspProv.includes('spicemoney')) {
                        balances.roinet -= amt;
                        updateRoinetDelta(t.provider, -amt);
                    } else if (cspProv.includes('crgb') || cspProv.includes('cgb')) {
                        balances.crgb -= amt;
                        updateCgbDelta(t.provider, -amt);
                    } else {
                        // fallback: deduct from online
                        balances.online -= amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    }
                    balances.expense += amt;
                    const cspExpCat = (t.note || 'CSP Subscription').trim() || 'CSP Subscription';
                    expenseBreakdown[cspExpCat] = (expenseBreakdown[cspExpCat] || 0) + amt;
                } else if (t.type === 'DAMAGED_CURRENCY') {
                    balances.cash -= amt;
                    balances.damaged += amt;
                } else if (t.type === 'DAMAGED_RECOVERY') {
                    balances.damaged -= amt;
                    if (provider === 'cash') balances.cash += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.depositBy || provider)] += amt;
                        if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) balances.roinet += amt;
                        else if (provider.includes('crgb') || provider.includes('cgb')) { balances.crgb += amt; updateCgbDelta(t.provider, amt); }
                        else if (provider.includes('jio')) balances.jio += amt;
                    }
                } else if (t.type === 'CASH_WITHDRAWAL') {
                    balances.online -= amt;
                    onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    balances.cash += amt;
                } else if (t.type === 'CASH_DEPOSIT') {
                    balances.cash -= amt;
                    balances.online += amt;
                    onlineBreakdown[getOnlineDest(t.depositBy)] += amt;
                } else if (t.type === 'OTHER_INCOME') {
                    if (provider === 'cash') balances.cash += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] += amt;
                    }
                } else if (t.type === 'EMI_COLLECTION' || t.type === 'INTEREST_INCOME' || t.type === 'PROCESSING_FEE') {
                    if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) balances.cash += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.depositBy || provider)] += amt;
                    }
                } else if (t.type === 'EMI_REVERSAL' || t.type === 'EMI_DISBURSEMENT') {
                    if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) balances.cash -= amt;
                    else {
                        balances.online -= amt;
                        onlineBreakdown[getOnlineDest(t.depositBy || provider)] -= amt;
                    }
                } else if (t.type === 'SETTLEMENT') {
                    balances.online += amt;
                    if (t.depositBy || provider) onlineBreakdown[getOnlineDest(t.depositBy || provider)] += amt;
                    
                    if (t.chargesType === 'Online') {
                        balances.online -= chg;
                        if (t.chargesAccount || t.depositBy || provider) onlineBreakdown[getOnlineDest(t.chargesAccount || t.depositBy || provider)] -= chg;
                    }
                    else balances.cash -= chg;
                    
                    const totalDeduction = amt + chg;
                    if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                        balances.roinet -= totalDeduction;
                        updateRoinetDelta(provider, -totalDeduction);
                    }
                    else if (provider.includes('crgb') || provider.includes('cgb')) { balances.crgb -= totalDeduction; updateCgbDelta(t.provider, -totalDeduction); }
                    else if (provider.includes('jio')) balances.jio -= totalDeduction;
                    else {
                        balances.online -= totalDeduction;
                        onlineBreakdown[getOnlineDest(t.depositBy)] -= totalDeduction;
                    }
                    balances.expense += chg;
                    if (chg > 0) expenseBreakdown['Settlement Charges'] = (expenseBreakdown['Settlement Charges'] || 0) + chg;
                } else if (t.type === 'ONLINE_WORK') {
                    balances.online -= amt;
                    const debitedDest = getOnlineDest(t.depositBy);
                    onlineBreakdown[debitedDest] -= amt;

                    if (provider === 'cash') {
                        balances.cash += amt;
                    } else {
                        balances.online += amt;
                        const receivedDest = getOnlineDest(t.receivedIn);
                        onlineBreakdown[receivedDest] += amt;
                    }

                    // Handle charges (already handled globally at the top of the loop)
                } else if (t.type === 'ADD_CAPITAL') {
                    if (provider === 'cash') balances.cash += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] += amt;
                    }
                    balances.capital += amt;
                } else if (t.type === 'SHARE_WITHDRAWN') {
                    if (provider === 'cash') balances.cash -= amt;
                    else {
                        balances.online -= amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    }
                    balances.withdrawal += amt;
                } else if (t.type === 'PENDING_ADD') {
                    balances.pending += amt;
                    if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) balances.cash -= amt;
                    else {
                        balances.online -= amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] -= amt;
                    }
                } else if (t.type === 'PENDING_REMOVE') {
                    balances.pending -= amt;
                    if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) balances.cash += amt;
                    else {
                        balances.online += amt;
                        onlineBreakdown[getOnlineDest(t.depositBy)] += amt;
                    }
                } else if (t.type === 'ONLINE_EXCHANGE') {
                    let sourceDest = 'other';
                    let targetDest = 'other';
                    const sourceProv = (t.paymentApp || '').toLowerCase();
                    const targetProv = (t.provider || '').toLowerCase();
                    
                    if (sourceProv.includes('parsu')) sourceDest = 'online_p1';
                    else if (sourceProv.includes('shop')) sourceDest = 'online_p2';
                    else if (sourceProv.includes('dalai')) sourceDest = 'online_p3';

                    if (targetProv.includes('parsu')) targetDest = 'online_p1';
                    else if (targetProv.includes('shop')) targetDest = 'online_p2';
                    else if (targetProv.includes('dalai')) targetDest = 'online_p3';

                    onlineBreakdown[sourceDest] -= amt;
                    onlineBreakdown[targetDest] += amt;
                } else if (t.type === 'CSP_WALLET_LOAD') {
                    balances.online -= amt;
                    const sourceDest = getOnlineDest(t.paymentApp || t.depositBy);
                    onlineBreakdown[sourceDest] -= amt;

                    const walletProv = (t.provider || t.receivedIn || '').trim().toLowerCase();
                    if (walletProv.includes('crgb') || walletProv.includes('cgb')) {
                        balances.crgb += amt;
                        updateCgbDelta(t.provider || walletProv, amt);
                    } else {
                        balances.roinet += amt;
                        updateRoinetDelta(t.provider || walletProv, amt);
                    }
                }

                // Capture the latest change for each category
                Object.keys(balances).forEach(key => {
                    const diff = balances[key] - prevBals[key];
                    if (diff !== 0) {
                        lastChanges[key] = diff;
                    }
                });

                // Calculate exact deltas for Online breakdown if there was online movement
                const d1 = onlineBreakdown.online_p1 - prevOnlineBreakdown.online_p1;
                const d2 = onlineBreakdown.online_p2 - prevOnlineBreakdown.online_p2;
                const d3 = onlineBreakdown.online_p3 - prevOnlineBreakdown.online_p3;
                const dother = onlineBreakdown.other - prevOnlineBreakdown.other;

                const d_r1 = roinetBreakdown.roinet_1 - prevRoinetBreakdown.roinet_1;
                const d_r2 = roinetBreakdown.roinet_2 - prevRoinetBreakdown.roinet_2;
                const d_a1 = roinetBreakdown.airtel_1 - prevRoinetBreakdown.airtel_1;
                const d_a2 = roinetBreakdown.airtel_2 - prevRoinetBreakdown.airtel_2;
                const d_sm = roinetBreakdown.spicemoney - prevRoinetBreakdown.spicemoney;
                const d_crgb = (balances.crgb || 0) - (prevBals.crgb || 0);
                const d_c1 = cgbBreakdown.cgb_1 - prevCgbBreakdown.cgb_1;
                const d_c2 = cgbBreakdown.cgb_2 - prevCgbBreakdown.cgb_2;
                const effective_cgb_1 = (d_c1 !== 0) ? d_c1 : ((d_c2 === 0 && d_crgb !== 0) ? d_crgb : 0);

                t.subAccountDeltas = {
                    online_p1: d1,
                    online_p2: d2,
                    online_p3: d3,
                    other: dother,
                    roinet_1: d_r1,
                    roinet_2: d_r2,
                    airtel_1: d_a1,
                    airtel_2: d_a2,
                    spicemoney: d_sm,
                    crgb: d_crgb,
                    cgb: d_crgb,
                    cgb_1: effective_cgb_1,
                    cgb_2: d_c2
                };

                t.subAccountBalances = {
                    online_p1: parseFloat(opValues.online_p1 || 0) + onlineBreakdown.online_p1,
                    online_p2: parseFloat(opValues.online_p2 || 0) + onlineBreakdown.online_p2,
                    online_p3: parseFloat(opValues.online_p3 || 0) + onlineBreakdown.online_p3,
                    other: parseFloat(opValues.other || 0) + onlineBreakdown.other,
                    roinet_1: (totalSplitOpening > 0 ? opRoinet1 : roinetOpeningFallback) + roinetBreakdown.roinet_1,
                    roinet_2: opRoinet2 + roinetBreakdown.roinet_2,
                    airtel_1: opAirtel1 + roinetBreakdown.airtel_1,
                    airtel_2: opAirtel2 + roinetBreakdown.airtel_2,
                    spicemoney: opSpiceMoney + roinetBreakdown.spicemoney,
                    crgb: parseFloat(opValues.crgb || 0) + (balances.crgb || 0),
                    cgb: parseFloat(opValues.crgb || 0) + (balances.crgb || 0),
                    cgb_1: opCgbFinal1 + cgbBreakdown.cgb_1,
                    cgb_2: opCgbFinal2 + cgbBreakdown.cgb_2
                };

                const hasOnlineMovement = 
                    (balances.online !== prevBals.online) ||
                    (onlineBreakdown.online_p1 !== prevOnlineBreakdown.online_p1) ||
                    (onlineBreakdown.online_p2 !== prevOnlineBreakdown.online_p2) ||
                    (onlineBreakdown.online_p3 !== prevOnlineBreakdown.online_p3) ||
                    (onlineBreakdown.other !== prevOnlineBreakdown.other);

                if (hasOnlineMovement) {
                    if (d1 !== 0) { lastOnlineChanges.online_p1 = d1; lastOnlineChanges.mostRecent = 'p1'; }
                    if (d2 !== 0) { lastOnlineChanges.online_p2 = d2; lastOnlineChanges.mostRecent = 'p2'; }
                    if (d3 !== 0) { lastOnlineChanges.online_p3 = d3; lastOnlineChanges.mostRecent = 'p3'; }
                    if (dother !== 0) { lastOnlineChanges.other = dother; lastOnlineChanges.mostRecent = 'other'; }
                    
                    const dtotal = balances.online - prevBals.online;
                    if (dtotal !== 0) lastOnlineChanges.total = dtotal;
                }

                // Calculate exact deltas for Roinet breakdown if there was roinet movement
                const hasRoinetMovement = 
                    (balances.roinet !== prevBals.roinet) ||
                    (roinetBreakdown.roinet_1 !== prevRoinetBreakdown.roinet_1) ||
                    (roinetBreakdown.roinet_2 !== prevRoinetBreakdown.roinet_2) ||
                    (roinetBreakdown.airtel_1 !== prevRoinetBreakdown.airtel_1) ||
                    (roinetBreakdown.airtel_2 !== prevRoinetBreakdown.airtel_2) ||
                    (roinetBreakdown.spicemoney !== prevRoinetBreakdown.spicemoney);

                if (hasRoinetMovement) {
                    if (d_r1 !== 0) { lastRoinetChanges.roinet_1 = d_r1; lastRoinetChanges.mostRecent = 'roinet_1'; }
                    if (d_r2 !== 0) { lastRoinetChanges.roinet_2 = d_r2; lastRoinetChanges.mostRecent = 'roinet_2'; }
                    if (d_a1 !== 0) { lastRoinetChanges.airtel_1 = d_a1; lastRoinetChanges.mostRecent = 'airtel_1'; }
                    if (d_a2 !== 0) { lastRoinetChanges.airtel_2 = d_a2; lastRoinetChanges.mostRecent = 'airtel_2'; }
                    if (d_sm !== 0) { lastRoinetChanges.spicemoney = d_sm; lastRoinetChanges.mostRecent = 'spicemoney'; }
                    
                    const d_total = balances.roinet - prevBals.roinet;
                    if (d_total !== 0) lastRoinetChanges.total = d_total;
                }
                const hasCgbMovement = (balances.crgb !== prevBals.crgb) || (d_c1 !== 0) || (d_c2 !== 0);
                if (hasCgbMovement) {
                    if (d_c1 !== 0) { lastCgbChanges.cgb_1 = d_c1; lastCgbChanges.mostRecent = 'cgb_1'; }
                    if (d_c2 !== 0) { lastCgbChanges.cgb_2 = d_c2; lastCgbChanges.mostRecent = 'cgb_2'; }
                    const d_c_total = balances.crgb - prevBals.crgb;
                    if (d_c_total !== 0) lastCgbChanges.total = d_c_total;
                }

            });

            const fmt = (val) => `₹ ${val.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
            const fmtChange = (val) => {
                const sign = val > 0 ? '+' : (val < 0 ? '-' : '');
                return `${sign}₹${Math.abs(val).toLocaleString('en-IN')}`;
            };

            if (renderSeq !== _dailyBalRenderSeq) return;
            if (!balOpts.isDateRange) {
                const ids = ['cash', 'online', 'roinet', 'jio', 'crgb', 'pending', 'expense', 'damaged', 'credit-ledger', 'cust-deposit', 'capital', 'withdrawal'];

                ids.forEach(id => {
                    const d = document.getElementById(`summary-${id}-balance`);
                    const o = document.getElementById(`op-${id}`);
                    const c = document.getElementById(`cl-${id}`);
                    const changeVal = lastChanges[id] || 0;

                    if (d) {
                        d.innerText = fmtChange(changeVal);
                        if (changeVal > 0) {
                            d.classList.remove('text-rose-500', 'dark:text-rose-400');
                        } else if (changeVal < 0) {
                            d.classList.add('text-rose-500', 'dark:text-rose-400');
                        }
                    }
                    if (o) o.innerText = `₹ ${parseFloat(opValues[id] || 0).toLocaleString('en-IN')}`;
                    if (c) c.innerText = `₹ ${(parseFloat(opValues[id] || 0) + (balances[id] || 0)).toLocaleString('en-IN')}`;
                });
                if (renderSeq !== _dailyBalRenderSeq) return;
                // Keep pure Daily/Bank Pending snapshot and refresh combined Pending card (Daily + Mobile Finance)
                window._dailyPendingOnly = {
                    op: parseFloat(opValues.pending || 0),
                    chg: lastChanges.pending || 0,
                    cl: parseFloat(opValues.pending || 0) + (balances.pending || 0)
                };
                if (typeof window.syncCombinedPendingCard === 'function') {
                    window.syncCombinedPendingCard();
                }
                // Update global available cash for validation
                currentAvailableCash = (parseFloat(opValues.cash || 0) + (balances.cash || 0));
                currentAvailableOnline = (parseFloat(opValues.online || 0) + (balances.online || 0));
                currentAvailableJio = (parseFloat(opValues.jio || 0) + (balances.jio || 0));
                currentAvailableDamaged = (parseFloat(opValues.damaged || 0) + (balances.damaged || 0));
                currentAvailableCrgb = (parseFloat(opValues.crgb || 0) + (balances.crgb || 0));

                if (!balOpts.skipLowCashCheck && typeof window.checkLowCashAlert === 'function') {
                    window.checkLowCashAlert(currentAvailableCash, date);
                }

                currentAvailableRoinet1 = parseFloat(details.roinet_1 || 0) + roinetBreakdown.roinet_1;
                currentAvailableRoinet2 = parseFloat(details.roinet_2 || 0) + roinetBreakdown.roinet_2;
                currentAvailableAirtel1 = parseFloat(details.airtel_1 || 0) + roinetBreakdown.airtel_1;
                currentAvailableAirtel2 = parseFloat(details.airtel_2 || 0) + roinetBreakdown.airtel_2;
                currentAvailableSpiceMoney = parseFloat(details.spicemoney || 0) + roinetBreakdown.spicemoney;
            }

            window._roinetBreakdown = {
                opening: {
                    roinet_1: totalSplitOpening > 0 ? opRoinet1 : roinetOpeningFallback,
                    roinet_2: opRoinet2,
                    airtel_1: opAirtel1,
                    airtel_2: opAirtel2,
                    spicemoney: opSpiceMoney,
                    total: roinetOpeningFallback
                },
                closing: {
                    roinet_1: (totalSplitOpening > 0 ? opRoinet1 : roinetOpeningFallback) + roinetBreakdown.roinet_1,
                    roinet_2: opRoinet2 + roinetBreakdown.roinet_2,
                    airtel_1: opAirtel1 + roinetBreakdown.airtel_1,
                    airtel_2: opAirtel2 + roinetBreakdown.airtel_2,
                    spicemoney: opSpiceMoney + roinetBreakdown.spicemoney,
                    total: roinetOpeningFallback + (balances.roinet || 0)
                },
                lastChange: {
                    roinet_1: lastRoinetChanges.roinet_1,
                    roinet_2: lastRoinetChanges.roinet_2,
                    airtel_1: lastRoinetChanges.airtel_1,
                    airtel_2: lastRoinetChanges.airtel_2,
                    spicemoney: lastRoinetChanges.spicemoney,
                    total: lastRoinetChanges.total,
                    mostRecent: lastRoinetChanges.mostRecent
                }
            };

            currentAvailableCgb1 = opCgbFinal1 + cgbBreakdown.cgb_1;
            currentAvailableCgb2 = opCgbFinal2 + cgbBreakdown.cgb_2;
            currentAvailableCrgb = cgbOpeningFallback + (balances.crgb || 0);

            window._cgbBreakdown = {
                opening: {
                    cgb_1: opCgbFinal1,
                    cgb_2: opCgbFinal2,
                    total: cgbOpeningFallback
                },
                closing: {
                    cgb_1: opCgbFinal1 + cgbBreakdown.cgb_1,
                    cgb_2: opCgbFinal2 + cgbBreakdown.cgb_2,
                    total: cgbOpeningFallback + (balances.crgb || 0)
                },
                lastChange: {
                    cgb_1: lastCgbChanges.cgb_1,
                    cgb_2: lastCgbChanges.cgb_2,
                    total: lastCgbChanges.total,
                    mostRecent: lastCgbChanges.mostRecent
                }
            };
            window._crgbBreakdown = window._cgbBreakdown;
            
            const opOnlineP1 = parseFloat(details.online_p1 || 0) - (yesterdaySubWithdrawals['online_p1'] || 0);
            const opOnlineP2 = parseFloat(details.online_p2 || 0) - (yesterdaySubWithdrawals['online_p2'] || 0);
            const opOnlineP3 = parseFloat(details.online_p3 || 0) - (yesterdaySubWithdrawals['online_p3'] || 0);
            const totalSplitOnline = opOnlineP1 + opOnlineP2 + opOnlineP3;
            const onlineOpeningFallback = parseFloat(opValues.online || 0);

            window._onlineBreakdown = {
                opening: {
                    online_p1: opOnlineP1,
                    online_p2: opOnlineP2,
                    online_p3: opOnlineP3,
                    other: totalSplitOnline > 0 ? (onlineOpeningFallback - totalSplitOnline) : onlineOpeningFallback,
                    total: onlineOpeningFallback
                },
                closing: {
                    online_p1: opOnlineP1 + onlineBreakdown.online_p1,
                    online_p2: opOnlineP2 + onlineBreakdown.online_p2,
                    online_p3: opOnlineP3 + onlineBreakdown.online_p3,
                    other: (totalSplitOnline > 0 ? (onlineOpeningFallback - totalSplitOnline) : onlineOpeningFallback) + onlineBreakdown.other,
                    total: onlineOpeningFallback + balances.online
                },
                lastChange: {
                    online_p1: lastOnlineChanges.online_p1,
                    online_p2: lastOnlineChanges.online_p2,
                    online_p3: lastOnlineChanges.online_p3,
                    other: lastOnlineChanges.other,
                    total: lastOnlineChanges.total,
                    mostRecent: lastOnlineChanges.mostRecent
                }
            };
            
            window._expenseBreakdown = expenseBreakdown;
            window._custDepositBreakdown = custDepositBreakdown;
            renderBadgesAndTable();
        } catch (err) {
            console.error('Error updating daily balances:', err);
        }
    };


    const renderBadgesAndTable = () => {
        const tableBody = document.getElementById('daily-txn-table-body');
        const form = document.getElementById('daily-txn-form');
        if (!tableBody) return;

        const getTsSec = (ts) => (ts && ts.seconds) ? ts.seconds : (ts && typeof ts.toDate === 'function' ? Math.floor(ts.toDate().getTime() / 1000) : 0);
        const txns = [...allTxnsForDate];
        txns.sort((a, b) => {
            if (window.isAllTimeSearchMode) {
                const dA = String(a.date || '');
                const dB = String(b.date || '');
                if (dA !== dB) return dB.localeCompare(dA);
            }
            return getTsSec(b.timestamp) - getTsSec(a.timestamp);
        });

        // Calculate type-wise stats (Always based on ALL txns for the date)
        const stats = txns.reduce((acc, txn) => {
            const type = txn.type;
            if (!acc[type]) acc[type] = { count: 0, amount: 0, charges: 0 };
            acc[type].count++;
            acc[type].amount += parseFloat(txn.amount || 0);
            acc[type].charges += parseFloat(txn.charges || 0);
            return acc;
        }, {});

        // Types jo count/volume se exclude honge
        const excludedTypes = ['FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'ADMIN_DEPOSIT', 'ADMIN_WITHDRAWAL', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'JIO_RECHARGE', 'GOLD_SIP', 'DAMAGED_CURRENCY', 'DAMAGED_RECOVERY', 'CUST_MONEY_IN', 'CUST_MONEY_OUT', 'DAILY_EXPENSE', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'SETTLEMENT', 'PENDING_ADD', 'PENDING_REMOVE', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_REVERSAL', 'EMI_DISBURSEMENT'];
        const includedVolumeTypes = ['AEPS', 'MATM', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'AADHAAR_PAY'];

        const countableTxns = txns.filter(t => !excludedTypes.includes(t.type));
        const volumeTxns = txns.filter(t => includedVolumeTypes.includes(t.type));

        const totalDayAmount = volumeTxns.reduce((sum, t) => sum + parseFloat(t.amount || 0), 0);
        const totalDayCharges = countableTxns.reduce((sum, t) => sum + parseFloat(t.charges || 0), 0);

        const summaryArea = document.getElementById('summary-badges-area');
        if (summaryArea) {
            summaryArea.innerHTML = '';
            MASTER_TXN_TYPES.forEach(config => {
                let count = 0;
                let amount = 0;
                let fees = 0;

                if (config.type === 'ALL') {
                    count = countableTxns.length;
                    amount = totalDayAmount;
                    fees = totalDayCharges;
                } else if (config.type === 'PENDING') {
                    const sAdd = stats['PENDING_ADD'] || { count: 0, amount: 0, charges: 0 };
                    const sRem = stats['PENDING_REMOVE'] || { count: 0, amount: 0, charges: 0 };
                    count = sAdd.count + sRem.count;
                    amount = sAdd.amount - sRem.amount;
                    fees = sAdd.charges + sRem.charges;
                } else {
                    const s = stats[config.type] || { count: 0, amount: 0, charges: 0 };
                    count = s.count;
                    amount = s.amount;
                    fees = s.charges;
                }

                const isActive = currentTxnFilter === config.type;
                const card = document.createElement('div');
                card.className = `flex items-center justify-between p-2.5 rounded-2xl bg-gradient-to-br from-white to-slate-50 dark:from-slate-800 dark:to-slate-900 border ${isActive ? 'border-primary ring-2 ring-primary/40 shadow-md scale-[1.02]' : 'border-slate-200 dark:border-white/10 hover:border-slate-300 dark:hover:border-white/20 shadow-sm'} transition-all cursor-pointer group select-none relative overflow-hidden`;
                card.onclick = () => {
                    currentTxnFilter = config.type;
                    window.currentTxnFilter = config.type;
                    renderBadgesAndTable();
                };

                card.innerHTML = `
                    <div class="absolute left-0 top-0 bottom-0 w-1.5 ${config.borderLeft || 'bg-primary'}"></div>
                    <div class="flex items-center gap-2 pl-2 w-full">
                        <div class="size-8 rounded-xl ${config.bg} ${config.text} flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform">
                            <span class="material-symbols-outlined text-base">${config.icon}</span>
                        </div>
                        <div class="flex flex-col flex-1 min-w-0">
                            <div class="flex items-center justify-between gap-1 w-full">
                                <span class="text-[11px] font-black uppercase text-slate-800 dark:text-slate-200 truncate leading-none">${config.label}</span>
                                <span class="px-1.5 py-0.5 rounded-full bg-slate-100 dark:bg-white/10 text-[9px] font-extrabold text-slate-600 dark:text-slate-300 leading-none shrink-0">${count}</span>
                            </div>
                            <div class="flex flex-wrap items-baseline justify-between gap-x-1 gap-y-0.5 mt-1">
                                <span class="text-xs font-black ${isActive ? 'text-primary' : 'text-slate-900 dark:text-white'}">${amount < 0 ? '-' : ''}₹${Math.abs(amount).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span>
                                <span class="text-[9px] font-bold ${config.type === 'ALL' ? 'text-amber-500' : 'text-emerald-600 dark:text-emerald-400'} italic shrink-0">F: ₹${fees.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span>
                            </div>
                        </div>
                    </div>
                `;
                summaryArea.appendChild(card);
            });
        }

        // Update detail cards (if they exist in server DOM)
        const updateCard = (cardId, type) => {
            const s = stats[type] || { count: 0, amount: 0, charges: 0 };
            const countEl = document.getElementById(`card-${cardId}-count`);
            const amountEl = document.getElementById(`card-${cardId}-amount`);
            const feesEl = document.getElementById(`card-${cardId}-fees`);
            if (countEl) countEl.textContent = s.count;
            if (amountEl) amountEl.textContent = '₹' + s.amount.toLocaleString('en-IN');
            if (feesEl) feesEl.textContent = 'Fees: ₹' + s.charges.toLocaleString('en-IN');
        };

        updateCard('aeps', 'AEPS');
        updateCard('matm', 'MATM');
        updateCard('deposit', 'DEPOSIT');
        updateCard('withdrawal', 'WITHDRAWAL');
        updateCard('photocopy', 'PHOTOCOPY');
        updateCard('printout', 'PRINTOUT');
        updateCard('online-work', 'ONLINE_WORK');
        updateCard('passport', 'PASSPORT');
        updateCard('lamination', 'LAMINATION');

        updateCard('jio-topup', 'JIO_TOPUP');
        updateCard('dishtv', 'DISHTV_RECHARGE');
        updateCard('mobile-recharge', 'MOBILE_RECHARGE');
        updateCard('loan-repayment', 'LOAN_REPAYMENT');
        updateCard('jio-recharge', 'JIO_RECHARGE');
        updateCard('electricity', 'ELECTRICITY_BILL');
        updateCard('pan_card', 'PAN_CARD');
        updateCard('admin-deposit', 'FREE_DEPOSIT');
        updateCard('admin-withdrawal', 'FREE_WITHDRAWAL');
        updateCard('credit-given', 'CREDIT_GIVEN');
        updateCard('credit-received', 'CREDIT_RECEIVED');

        // Now filter the table data
        let txnsToRender = currentTxnFilter === 'ALL' ? txns : (currentTxnFilter === 'PENDING' ? txns.filter(t => ['PENDING_ADD', 'PENDING_REMOVE'].includes(t.type)) : txns.filter(t => t.type === currentTxnFilter));

        const isAccFilter = currentAccountFilter && currentAccountFilter !== 'ALL';
        if (isAccFilter) {
            txnsToRender = txnsToRender.filter(t => t.subAccountDeltas && Math.abs(t.subAccountDeltas[currentAccountFilter] || 0) > 0);
        }

        if (!isAccFilter && window.showOnlyLast10 && !window.isAllTimeSearchMode) {
            txnsToRender = txnsToRender.slice(0, 10);
        }

        let totalMatchedRangeRows = txnsToRender.length;
        const pagBar = document.getElementById('date-range-pagination-bar');
        const pagInfo = document.getElementById('date-range-pagination-info');
        const showAllPagBtn = document.getElementById('date-range-show-all-btn');

        if (window.isAllTimeSearchMode) {
            const term = searchInput ? searchInput.value.toLowerCase().trim() : '';
            const keywords = term.split(/\s+/).filter(k => k.length > 0);
            
            if (keywords.length > 0) {
                txnsToRender = txnsToRender.filter(txn => {
                    const bankName = (txn.bankName || '').toLowerCase();
                    const note = (txn.note || '').toLowerCase();
                    const remark = (txn.remark || '').toLowerCase();
                    const address = (txn.address || '').toLowerCase();
                    const extraDetails = (txn.extraDetails || '').toLowerCase();
                    const type = (txn.type || '').toLowerCase();
                    const amount = (txn.amount || '').toString();
                    const date = (txn.date || '').toLowerCase();
                    const provider = (txn.provider || '').toLowerCase();
                    const enteredBy = (txn.enteredBy || '').toLowerCase();
                    const enteredRole = (txn.enteredRole || '').toLowerCase();

                    const fullText = `${bankName} ${note} ${remark} ${address} ${extraDetails} ${type} ${amount} ${date} ${provider} ${enteredBy} ${enteredRole}`;
                    return keywords.every(keyword => {
                        if (!isNaN(keyword) && keyword !== '') {
                            const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                            // Exclude matches preceded by :, -, or # to avoid time, date, and serial numbers.
                            const regex = new RegExp(`(^|[^0-9:#-])${escaped}([^0-9:]|$)`);
                            return regex.test(fullText);
                        }
                        return fullText.includes(keyword);
                    });
                });
            }
            totalMatchedRangeRows = txnsToRender.length;
            const limitCount = Number.isFinite(window._dateRangeRenderLimit) ? Math.max(100, window._dateRangeRenderLimit) : (window._dateRangeRenderLimit === Infinity ? totalMatchedRangeRows : 300);
            txnsToRender = txnsToRender.slice(0, limitCount);
            if (allTimeSearchCountBadge) {
                if (keywords.length > 0) {
                    allTimeSearchCountBadge.innerText = totalMatchedRangeRows > txnsToRender.length
                        ? `Showing ${txnsToRender.length} of ${totalMatchedRangeRows} matched transactions`
                        : `Found ${totalMatchedRangeRows} transactions`;
                } else {
                    allTimeSearchCountBadge.innerText = totalMatchedRangeRows > txnsToRender.length
                        ? `Showing latest ${txnsToRender.length} transactions (Total: ${totalMatchedRangeRows})`
                        : `Showing all ${totalMatchedRangeRows} transactions`;
                }
            }
            if (pagBar) {
                if (totalMatchedRangeRows > txnsToRender.length) {
                    pagBar.classList.remove('hidden');
                    if (pagInfo) pagInfo.textContent = `Showing ${txnsToRender.length} of ${totalMatchedRangeRows} transactions`;
                    if (showAllPagBtn) showAllPagBtn.textContent = `Show All (${totalMatchedRangeRows})`;
                } else {
                    pagBar.classList.add('hidden');
                }
            }
        } else if (pagBar) {
            pagBar.classList.add('hidden');
        }

        const getShortBankName = (name) => {
            if (!name) return "";
            const n = name.toUpperCase().trim();
            const map = {
                'CHHATTISGARH GRAMEEN BANK': 'CGB',
                'CHHATTISGARH RAJYA GRAMIN BANK': 'CGB',
                'CHHATTISGARH GRAMIN BANK': 'CGB',
                'CRGB': 'CGB',
                'CGB': 'CGB',
                'STATE BANK OF INDIA': 'SBI',
                'INDIA POST PAYMENT BANK': 'IPPB',
                'BANK OF BARODA': 'BOB',
                'UCO BANK': 'UCO',
                'UNION BANK': 'UBI',
                'AIRTEL BANK': 'AIRTEL',
                'FINO BANK': 'FINO',
                'INDIAN BANK': 'INDIAN',
                'JILLA SAKAHARI BANK': 'JSB',
                'PUNJAB NATIONAL BANK': 'PNB',
                'HDFC BANK': 'HDFC',
                'ICICI BANK': 'ICICI',
                'AXIS BANK': 'AXIS',
                'CANARA BANK': 'CANARA',
                'BANK OF INDIA': 'BOI',
                'CENTRAL BANK OF INDIA': 'CBI',
                'IDBI BANK': 'IDBI',
                'KOTAK MAHINDRA BANK': 'KOTAK',
                'PAYTM PAYMENTS BANK': 'PAYTM'
            };
            return map[n] || name;
        };

        // Serial number sirf countable txns ke liye â€” latest first order mein
        const countableIds = txns
            .filter(t => !excludedTypes.includes(t.type))
            .map(t => t.id); // already sorted latest-first

        const getSetting = window.getAppSetting || ((k, d) => localStorage.getItem(k) !== 'false');
        const showBalanceDiff = getSetting('dtxn_showBalanceDiff', true);

        const CUSTOMER_BANK_TXN_TYPES = ['AEPS', 'MATM', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'AADHAAR_PAY'];

        const parseBankUrn = (txn) => {
            if (!txn.bankName) return { accName: '', accNumber: '', bankDisplay: '', typeDisplay: '' };
            if (CUSTOMER_BANK_TXN_TYPES.includes(txn.type)) {
                return { accName: '', accNumber: '', bankDisplay: String(txn.bankName || ''), typeDisplay: '' };
            }
            let holder = '';
            let bank = '';
            let type = '';
            let number = '';

            if (txn.accountId && window.cachedBankAccountsMap && window.cachedBankAccountsMap.has(String(txn.accountId))) {
                const acc = window.cachedBankAccountsMap.get(String(txn.accountId));
                if (acc && acc.name && acc.name.includes('|')) {
                    const p = acc.name.split('|');
                    holder = p[0] || '';
                    bank = p[1] || '';
                    number = p[2] || '';
                    type = p[3] || 'CURRENT';
                }
            }
            if (!bank && window.cachedBankAccountsMap) {
                for (const acc of window.cachedBankAccountsMap.values()) {
                    if (acc.name && acc.name.includes('|')) {
                        const p = acc.name.split('|');
                        const h = p[0] || '';
                        const t = p[3] || 'CURRENT';
                        const n = p[2] || '';
                        const matchStr = `${h.toUpperCase()} â€” ${t.toUpperCase()} â€” ${n}`;
                        if (matchStr === txn.bankName) {
                            holder = h;
                            bank = p[1] || '';
                            number = n;
                            type = t;
                            break;
                        }
                    }
                }
            }
            if (!bank && typeof txn.bankName === 'string' && txn.bankName.includes(' â€” ')) {
                const parts = txn.bankName.split(' â€” ');
                if (parts.length >= 3) {
                    holder = parts[0];
                    type = parts[1];
                    number = parts[2];
                    bank = 'BANK';
                } else if (parts.length === 2) {
                    holder = parts[0];
                    type = parts[1];
                    bank = 'BANK';
                }
            }
            if (!bank) {
                bank = String(txn.bankName || '');
            }
            return { accName: holder, accNumber: number, bankDisplay: bank, typeDisplay: type };
        };

        tableBody.innerHTML = '';

        const todayDateObj = new Date();
        const todayStr = `${todayDateObj.getFullYear()}-${String(todayDateObj.getMonth() + 1).padStart(2, '0')}-${String(todayDateObj.getDate()).padStart(2, '0')}`;
        const rowsFrag = document.createDocumentFragment();

        txnsToRender.forEach((txn, index) => {
            try {
            const tr = document.createElement('tr');
            tr.dataset.id = txn.id;
            tr.className = `hover:bg-primary/5 transition-colors group ${window.isCheckingMode && txn.checked ? 'bg-emerald-50/50 dark:bg-emerald-500/5 border-l-2 border-emerald-500' : ''}`;

            const safeType = String(txn.type || 'UNKNOWN');
            const tsSec = getTsSec(txn.timestamp);
            const time = tsSec ? new Date(tsSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--:--';
            const isExcluded = excludedTypes.includes(safeType);
            const serialPos = isAccFilter ? (txnsToRender.length - index) : (isExcluded ? null : (countableIds.length - countableIds.indexOf(txn.id)));

            const { accName, accNumber, bankDisplay, typeDisplay } = parseBankUrn(txn);
            const isAdvance = txn.date && txn.date > todayStr;

            tr.innerHTML = `
                <td class="checking-col-cell ${window.isCheckingMode ? '' : 'hidden'} px-1 py-1 text-center align-middle" data-txn-id="${txn.id}">
                    <div class="flex justify-center">
                        <button class="check-toggle-btn size-6 rounded border flex items-center justify-center transition-all ${txn.checked ? 'bg-emerald-500 border-emerald-500 text-white shadow-sm shadow-emerald-500/20' : 'bg-slate-50 dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-transparent hover:border-emerald-500 hover:text-emerald-500/30'}" data-checked="${txn.checked ? 'true' : 'false'}" data-id="${txn.id}">
                            <span class="material-symbols-outlined text-[16px]">${txn.checked ? 'check' : 'check'}</span>
                        </button>
                    </div>
                </td>
                <td class="px-1 py-1 serial-cell" data-original="${serialPos}" data-excluded="${isAccFilter ? false : isExcluded}">
                    <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 min-w-[28px] h-[22px] mx-auto">
                        <span class="serial-text text-[10px] font-bold text-slate-500 dark:text-slate-400">${isAccFilter ? ('#' + serialPos) : (isExcluded ? '-' : '#' + serialPos)}</span>
                    </div>
                </td>
                <td class="px-1 py-1 whitespace-nowrap">
                    <div class="flex flex-col gap-0.5 w-[76px] mx-auto">
                        <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 w-full h-[22px]">
                            <span class="text-[10px] font-bold text-slate-700 dark:text-slate-300 tracking-wide">${time || 'NA'}</span>
                        </div>
                        <div class="flex items-center justify-center px-1 py-0.5 rounded-md ${isAdvance ? 'bg-amber-100 dark:bg-amber-500/20 border-amber-300 dark:border-amber-500/30' : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700/50'} border w-full h-[22px]" ${isAdvance ? 'title="Advance Transaction"' : ''}>
                            <span class="text-[9px] font-bold ${isAdvance ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'} tracking-wide">${txn.date || 'NA'}</span>
                        </div>
                    </div>
                </td>

                <td class="px-1.5 py-1">
                    <div class="flex flex-col items-center gap-0.5 mx-auto w-full max-w-[130px]">
                        <span class="px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wide flex items-center justify-center gap-1 w-full h-[22px] whitespace-nowrap ${getTxnTypeColorClass(safeType)}">${
                    safeType === 'CASH_WITHDRAWAL' ? 'Cash Wdrl <span class="material-symbols-outlined text-[12px]">arrow_downward</span>' :
                    (safeType === 'CASH_DEPOSIT' ? 'Cash Dep <span class="material-symbols-outlined text-[12px]">arrow_upward</span>' : safeType.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase()))
                }</span>
                        ${safeType === 'GOLD_SIP' ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-black tracking-wide w-full h-[22px] flex items-center justify-center text-center whitespace-nowrap bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">Auto System</span>` : (txn.branch ? `<span class="px-1.5 py-0.5 rounded text-[9px] font-black tracking-wide w-full h-[22px] flex items-center justify-center text-center whitespace-nowrap ${txn.branch === 'Branch-2' ? 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-300/50 dark:border-amber-500/30' : 'bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-400 border border-indigo-300/50 dark:border-indigo-500/30'}">${txn.branch}</span>` : '')}
                    </div>
                </td>
                <td class="px-1.5 py-1">
                    <div class="flex flex-col gap-0.5 w-full min-w-[125px] max-w-[170px] mx-auto">
                        ${(() => {
                            let infoList = [];
                            if (bankDisplay) infoList.push(getShortBankName(bankDisplay) + (typeDisplay ? ' ' + typeDisplay : ''));
                            if (txn.paymentApp) infoList.push(txn.paymentApp);
                            if (txn.provider && txn.type !== 'SETTLEMENT') {
                                if (!infoList.includes(txn.provider)) infoList.push(txn.provider);
                            }
                            if (txn.depositBy) {
                                let prefix = '';
                                if (['WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'SETTLEMENT', 'CUST_MONEY_IN', 'CREDIT_RECEIVED', 'ADD_CAPITAL', 'PENDING_REMOVE', 'DAMAGED_RECOVERY', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE'].includes(txn.type)) prefix = 'Recv: ';
                                else if (['CUST_MONEY_OUT', 'CREDIT_GIVEN', 'SHARE_WITHDRAWN', 'JIO_TOPUP', 'DAILY_EXPENSE', 'CASH_WITHDRAWAL', 'PENDING_ADD', 'EMI_REVERSAL', 'EMI_DISBURSEMENT'].includes(txn.type)) prefix = 'Debit: ';
                                else if (txn.type === 'CASH_DEPOSIT') prefix = 'Credit: ';
                                else if (txn.type === 'ONLINE_WORK') prefix = 'Debit: ';
                                else prefix = 'Dep: ';
                                infoList.push(prefix + txn.depositBy);
                            }
                            
                            if (txn.receivedIn) {
                                let rPrefix = (txn.type === 'ONLINE_WORK' && txn.provider !== 'Cash') ? 'Recv: ' : 'Recv: ';
                                if (!infoList.includes(rPrefix + txn.receivedIn)) {
                                    infoList.push(rPrefix + txn.receivedIn);
                                }
                            }

                            if (['OTHER_INCOME', 'CSP_COMMISSION', 'PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(txn.type)) {
                                if ((['OTHER_INCOME', 'PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(txn.type) && txn.chargesType === 'Online' && txn.chargesAccount) || (txn.type === 'CSP_COMMISSION' && txn.provider && txn.provider !== 'Cash')) {
                                    let acc = txn.type === 'CSP_COMMISSION' ? txn.provider : txn.chargesAccount;
                                    infoList = ['Online', acc];
                                } else {
                                    infoList = ['Cash'];
                                }
                            } else if (txn.type === 'GOLD_SIP') {
                                infoList = ['Phonepe', txn.depositBy || 'Online(shop)'];
                            } else if (txn.type === 'CSP_WALLET_LOAD') {
                                infoList = ['Debit: ' + (txn.paymentApp || txn.depositBy || 'Online'), 'Credit: ' + (txn.provider || 'Wallet')];
                            }

                            let b1 = infoList[0] || 'NA';
                            let b2 = infoList.length > 1 ? infoList.slice(1).join(' | ') : 'NA';

                            const formatB = (str) => {
                                if (!str || String(str) === 'NA') return 'NA';
                                const s = String(str).trim();
                                const upper = s.toUpperCase();

                                // 1. Bank names: CGB or CRGB (with optional account type) -> normalize to CGB
                                if (/^(cgb|crgb)(\s+(current|savings|saving))?$/i.test(s)) {
                                    return s.replace(/^crgb/i, 'CGB').replace(/^cgb/i, 'CGB');
                                }

                                // 2. Known short bank codes
                                const shortBanks = ['SBI', 'BOB', 'PNB', 'IPPB', 'UCO', 'UBI', 'AIRTEL', 'FINO', 'INDIAN', 'JSB', 'CANARA', 'BOI', 'CBI', 'IDBI', 'KOTAK', 'PAYTM', 'HDFC', 'ICICI', 'AXIS'];
                                const firstWord = upper.split(/[\s|:]+/)[0];
                                if (shortBanks.includes(firstWord)) {
                                    return s;
                                }

                                // 3. BC Providers / Accounts (CGB BC / CRGB BC)
                                if (/cgb/i.test(s) || /crgb/i.test(s)) {
                                    if (/dalai/i.test(s) || /cgb_2/i.test(s) || /crgb_2/i.test(s)) return 'CGB BC (Dalai)';
                                    return 'CGB BC (Parsu)';
                                }

                                return s.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
                            };
                            
                            return '<div class="flex items-center justify-center px-1.5 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 w-full h-[22px]">' +
                                   '<span class="text-[10px] font-bold text-slate-700 dark:text-slate-300 truncate w-full text-center" title="' + String(b1).replace(/"/g, '&quot;') + '">' + formatB(b1) + '</span>' +
                                   '</div>' +
                                   '<div class="flex items-center justify-center px-1.5 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 w-full h-[22px]">' +
                                   '<span class="text-[9px] font-bold text-slate-500 dark:text-slate-400 truncate w-full text-center" title="' + String(b2).replace(/"/g, '&quot;') + '">' + formatB(b2) + '</span>' +
                                   '</div>';
                        })()}
                    </div>
                </td>
                <td class="px-1.5 py-1">
                    <div class="flex flex-col gap-0.5 w-full min-w-[135px] max-w-[210px] mx-auto">
                        ${(() => {
                            let d1 = 'NA';
                            let d2Arr = [];
                            if (txn.type === 'SETTLEMENT') {
                                d1 = (txn.provider || 'Wallet') + ' &rarr; ' + (getShortBankName(bankDisplay) || txn.bankName || 'Bank');
                                if (accName) d2Arr.push(accName);
                                if (accNumber) d2Arr.push(accNumber);
                                if (txn.remark) d2Arr.push(txn.remark);
                            } else if (txn.type === 'CSP_WALLET_LOAD') {
                                d1 = (txn.paymentApp || txn.depositBy || 'Online') + ' &rarr; ' + (txn.provider || 'Wallet');
                                if (txn.remark) d2Arr.push(txn.remark);
                            } else if (txn.type === 'OPEN_ACCOUNT') {
                                d1 = txn.note || 'Account Opening';
                                if (txn.accountNumber) d2Arr.push('A/c: ' + txn.accountNumber);
                                if (txn.mobileNumber) d2Arr.push('Mob: ' + txn.mobileNumber);
                                if (txn.extraDetails) d2Arr.push('Aadhaar: ' + txn.extraDetails);
                                if (txn.address) d2Arr.push(txn.address);
                            } else if (['CSP_COMMISSION'].includes(txn.type)) {
                                d1 = txn.provider || 'CSP Wallet';
                                d2Arr.push(txn.remark || 'CSP Commission');
                            } else if (!CUSTOMER_BANK_TXN_TYPES.includes(safeType) && accName) {
                                d1 = accName;
                                if (accNumber) d2Arr.push(accNumber);
                                if (txn.extraDetails) d2Arr.push(txn.extraDetails);
                                if (txn.address) d2Arr.push(txn.address);
                            } else if (txn.type === 'EMI_DISBURSEMENT') {
                                if (txn.customerName) {
                                    d1 = `${txn.customerName}${txn.emiAccountCode ? ` (${txn.emiAccountCode})` : ''}`;
                                    if (txn.dealerName) d2Arr.push(`Dealer: ${txn.dealerName}`);
                                    if (txn.remark) d2Arr.push(txn.remark);
                                } else {
                                    d1 = txn.note || 'Shop Payout';
                                    if (txn.remark) d2Arr.push(txn.remark);
                                }
                                if (txn.extraDetails) d2Arr.push(txn.extraDetails);
                            } else if (txn.type === 'LOAN_REPAYMENT') {
                                d1 = txn.note || txn.customerName || txn.remark || 'No Details';
                                if (txn.loanCompany) d2Arr.push('Co: ' + txn.loanCompany);
                                if (txn.address) d2Arr.push(txn.address);
                                if (txn.remark && txn.remark !== d1) d2Arr.push(txn.remark);
                            } else if (['CREDIT_GIVEN', 'CREDIT_RECEIVED', 'DAILY_EXPENSE', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_REVERSAL'].includes(txn.type)) {
                                d1 = txn.note || txn.customerName || (txn.type === 'DAILY_EXPENSE' ? 'Daily Expense' : 'No Name');
                                if (txn.remark) d2Arr.push(txn.remark);
                                if (txn.extraDetails) d2Arr.push(txn.extraDetails);
                            } else {
                                d1 = txn.remark || txn.note || txn.customerName || (txn.pages ? (txn.type === 'PHOTOCOPY' ? 'Photocopy' : (txn.type === 'PRINTOUT' ? 'Printout' : (txn.type === 'PASSPORT' ? 'Passport Photos' : 'Lamination'))) : (txn.type === 'QR_WITHDRAWAL' ? 'QR Withdrawal' : 'No Details'));
                                if (txn.pages) d2Arr.push(txn.type === 'LAMINATION' && txn.laminationSize ? txn.laminationSize + ' (' + txn.pages + ')' : txn.pages + ' ' + (txn.type === 'PASSPORT' ? (txn.pages === 1 ? 'Piece' : 'Pieces') : (txn.type === 'LAMINATION' ? (txn.pages === 1 ? 'Item' : 'Items') : (txn.pages === 1 ? 'Page' : 'Pages'))));
                                if (CUSTOMER_BANK_TXN_TYPES.includes(safeType) && bankDisplay) d2Arr.push('Bank: ' + getShortBankName(bankDisplay));
                                if (txn.extraDetails) d2Arr.push(txn.extraDetails);
                                if (txn.address) d2Arr.push(txn.address);
                            }
                            const d2 = d2Arr.length > 0 ? d2Arr.join(' | ') : 'NA';
                            const formatD = (str) => String(str) === 'NA' ? 'NA' : String(str).replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
                            return '<div class="flex items-center justify-center px-1.5 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 w-full h-[22px]">' +
                                   '<span class="text-[10px] font-bold text-slate-700 dark:text-slate-300 truncate w-full text-center" title="' + String(d1).replace(/"/g, '&quot;') + '">' + formatD(d1) + '</span>' +
                                   '</div>' +
                                   '<div class="flex items-center justify-center px-1.5 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 w-full h-[22px]">' +
                                   '<span class="text-[9px] font-bold text-slate-500 dark:text-slate-400 truncate w-full text-center" title="' + String(d2).replace(/"/g, '&quot;') + '">' + formatD(d2) + '</span>' +
                                   '</div>';
                        })()}
                    </div>
                </td>
                <td class="px-1 py-1 text-center">
                    <div class="flex flex-col gap-0.5 w-full min-w-[98px] max-w-[126px] mx-auto">
                        ${isAccFilter ? (() => {
                            const delta = (txn.subAccountDeltas && txn.subAccountDeltas[currentAccountFilter]) || 0;
                            const isAmtNA = ['CSP_COMMISSION', 'PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(safeType);
                            const rawAmt = isAmtNA ? 0 : parseFloat(txn.amount || 0);
                            const remAmt = txn.remainingAmount ? parseFloat(txn.remainingAmount) : 0;

                            let line1Html = '';
                            if (delta > 0) {
                                line1Html = `
                                    <div class="flex items-center justify-center gap-0.5 px-1 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-300 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-400 w-full h-[22px]">
                                        <span class="material-symbols-outlined text-[11px] shrink-0">arrow_downward</span>
                                        <span class="text-[11px] font-black tracking-wide truncate">+₹${delta.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                    </div>`;
                            } else if (delta < 0) {
                                line1Html = `
                                    <div class="flex items-center justify-center gap-0.5 px-1 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/15 border border-rose-300 dark:border-rose-500/30 text-rose-700 dark:text-rose-400 w-full h-[22px]">
                                        <span class="material-symbols-outlined text-[11px] shrink-0">arrow_upward</span>
                                        <span class="text-[11px] font-black tracking-wide truncate">-₹${Math.abs(delta).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                    </div>`;
                            } else {
                                line1Html = `
                                    <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 w-full h-[22px]">
                                        <span class="text-[10px] font-bold text-slate-400">₹0 (No Chg)</span>
                                    </div>`;
                            }

                            let line2Html = '';
                            if (remAmt > 0 && rawAmt > 0) {
                                line2Html = `
                                    <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 w-full h-[22px]" title="Txn: ₹${rawAmt.toLocaleString('en-IN')} | Rem: ₹${remAmt.toLocaleString('en-IN')}">
                                        <span class="text-[9px] font-bold text-amber-700 dark:text-amber-400 tracking-tight truncate">T:₹${rawAmt.toLocaleString('en-IN')} | R:₹${remAmt.toLocaleString('en-IN')}</span>
                                    </div>`;
                            } else if (remAmt > 0) {
                                line2Html = `
                                    <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 w-full h-[22px]">
                                        <span class="text-[9px] font-bold text-amber-700 dark:text-amber-400 tracking-wide">Rem: ₹${remAmt.toLocaleString('en-IN')}</span>
                                    </div>`;
                            } else if (rawAmt > 0) {
                                line2Html = `
                                    <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 w-full h-[22px]">
                                        <span class="text-[9px] font-bold text-slate-600 dark:text-slate-300 tracking-wide">Txn: ₹${rawAmt.toLocaleString('en-IN')}</span>
                                    </div>`;
                            } else {
                                line2Html = `
                                    <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 w-full h-[22px]">
                                        <span class="text-[9px] font-bold text-slate-400 uppercase tracking-widest">${delta > 0 ? 'Credit In' : (delta < 0 ? 'Debit Out' : 'NA')}</span>
                                    </div>`;
                            }

                            return line1Html + line2Html;
                        })() : (() => {
                            const isAmtOnlyNA = ['CSP_COMMISSION', 'PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION', 'OTHER_INCOME'].includes(txn.type);
                            const topPill = isAmtOnlyNA ? `
                                <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 w-full h-[22px]">
                                    <span class="text-[10px] font-bold text-slate-400 uppercase tracking-widest">NA</span>
                                </div>
                            ` : `
                                <div class="flex items-center justify-center px-1 py-0.5 rounded-md ${txn.type === 'DAILY_EXPENSE' ? 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400' : 'bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/20 text-blue-700 dark:text-blue-400'} border w-full h-[22px]">
                                    <span class="text-[11px] font-black tracking-wide">₹${parseFloat(txn.amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                                </div>
                            `;
                            if (txn.remainingAmount) {
                                return topPill + `
                                    <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/20 w-full h-[22px]">
                                        <span class="text-[9px] font-bold text-amber-700 dark:text-amber-400 tracking-wide">Rem: ₹${parseFloat(txn.remainingAmount).toLocaleString('en-IN')}</span>
                                    </div>
                                `;
                            }
                            let amtAccRaw = '';
                            if (!isAmtOnlyNA) {
                                if (txn.type === 'ONLINE_WORK' || txn.type === 'GOLD_SIP') {
                                    amtAccRaw = txn.depositBy || txn.provider || '';
                                } else if (txn.type === 'QR_WITHDRAWAL' || txn.type === 'CSP_WALLET_LOAD') {
                                    amtAccRaw = txn.paymentApp || txn.depositBy || txn.provider || '';
                                } else if (['MOBILE_RECHARGE', 'DISHTV_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT', 'JIO_RECHARGE', 'SETTLEMENT', 'OPEN_ACCOUNT', 'CSP_SUBSCRIPTION'].includes(txn.type)) {
                                    amtAccRaw = txn.provider || txn.depositBy || '';
                                } else if (['AEPS', 'MATM', 'AADHAAR_PAY', 'WITHDRAWAL', 'FREE_WITHDRAWAL', 'ADMIN_WITHDRAWAL', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'ADMIN_DEPOSIT'].includes(txn.type)) {
                                    amtAccRaw = txn.depositBy || txn.provider || '';
                                } else {
                                    const pLow = String(txn.provider || '').trim().toLowerCase();
                                    const dLow = String(txn.depositBy || '').trim().toLowerCase();
                                    amtAccRaw = (pLow === 'cash' || dLow === 'cash') ? 'Cash' : (txn.depositBy || txn.provider || '');
                                }
                            }
                            const amtAccClean = String(amtAccRaw || '').trim();
                            if (!amtAccClean) {
                                return topPill + `
                                    <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 w-full h-[22px]">
                                        <span class="text-[9px] font-bold text-slate-400 uppercase tracking-widest">NA</span>
                                    </div>
                                `;
                            }
                            const amtAccDisplay = amtAccClean.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, ch => ch.toUpperCase());
                            const isCashAcc = amtAccClean.toLowerCase() === 'cash';
                            const isDebitAccent = ['ONLINE_WORK', 'DAILY_EXPENSE', 'GOLD_SIP', 'CREDIT_GIVEN', 'CUST_MONEY_OUT', 'SHARE_WITHDRAWN', 'JIO_TOPUP', 'EMI_DISBURSEMENT', 'EMI_REVERSAL', 'PENDING_ADD', 'CASH_WITHDRAWAL'].includes(txn.type);
                            const pillCls = isCashAcc
                                ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/20 text-emerald-700 dark:text-emerald-400'
                                : (isDebitAccent
                                    ? 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400'
                                    : 'bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/20 text-blue-700 dark:text-blue-400');
                            const titleTxt = (isDebitAccent ? 'Debited From: ' : 'Account: ') + amtAccDisplay;
                            return topPill + `
                                <div class="flex items-center justify-center px-1.5 py-0.5 rounded-md border w-full h-[22px] ${pillCls}" title="${titleTxt.replace(/"/g, '&quot;')}">
                                    <span class="text-[9px] font-black tracking-wide truncate max-w-full">${amtAccDisplay}</span>
                                </div>
                            `;
                        })()}
                    </div>
                </td>
                <td class="px-1 py-1 text-center charges-col-cell">
                    <div class="flex flex-col gap-0.5 w-full min-w-[65px] max-w-[85px] mx-auto">
                        ${(['PENDING_ADD', 'PENDING_REMOVE'].includes(txn.type)) || ((['GOLD_SIP', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'ADMIN_DEPOSIT', 'ADMIN_WITHDRAWAL', 'DAMAGED_CURRENCY', 'DAMAGED_RECOVERY', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'CUST_MONEY_IN', 'CUST_MONEY_OUT', 'DAILY_EXPENSE', 'JIO_RECHARGE', 'DISH_TV', 'JIO_TOPUP', 'SETTLEMENT', 'CSP_COMMISSION', 'OTHER_INCOME', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_COLLECTION', 'EMI_DISBURSEMENT', 'EMI_REVERSAL', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT'].includes(txn.type)) && parseFloat(txn.charges || 0) === 0) ? `
                            <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 w-full h-[22px]">
                                <span class="text-[10px] font-bold text-slate-400 uppercase tracking-widest">NA</span>
                            </div>
                            <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 w-full h-[22px]">
                                <span class="text-[9px] font-bold text-slate-400 uppercase tracking-widest">NA</span>
                            </div>
                        ` : `
                            <div class="flex items-center justify-center px-1 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-500/10 border border-indigo-200 dark:border-indigo-500/20 w-full h-[22px]">
                                <span class="text-[11px] font-black text-indigo-700 dark:text-indigo-400 tracking-wide">₹${parseFloat(txn.charges || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                            </div>
                            <div class="flex items-center justify-center px-1 py-0.5 rounded-md ${(['SETTLEMENT', 'CSP_COMMISSION'].includes(txn.type)) ? 'bg-indigo-50 dark:bg-indigo-500/10 border-indigo-200 dark:border-indigo-500/20 text-indigo-700 dark:text-indigo-400' : (txn.chargesType === 'Online' ? 'bg-blue-50 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/20 text-blue-700 dark:text-blue-400' : 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/20 text-emerald-700 dark:text-emerald-400')} border w-full h-[22px]">
                                <span class="text-[9px] font-black capitalize tracking-widest truncate max-w-full" title="${(['SETTLEMENT', 'CSP_COMMISSION'].includes(txn.type)) ? 'Wallet' : (txn.chargesType === 'Online' && (txn.chargesAccount || txn.depositBy) ? (txn.chargesAccount || txn.depositBy) : (txn.chargesType || 'Cash'))}">${(['SETTLEMENT', 'CSP_COMMISSION'].includes(txn.type)) ? 'Wallet' : (txn.chargesType === 'Online' && (txn.chargesAccount || txn.depositBy) ? (txn.chargesAccount || txn.depositBy) : (txn.chargesType || 'Cash'))}</span>
                            </div>
                        `}
                    </div>
                </td>
                <td class="px-1.5 py-1 balance-col-cell whitespace-nowrap">
                    <div class="flex flex-col items-center justify-center gap-0.5 w-full min-w-[145px] max-w-[165px] mx-auto">
                        ${isAccFilter ? (() => {
                            const delta = (txn.subAccountDeltas && txn.subAccountDeltas[currentAccountFilter]) || 0;
                            const accBal = (txn.subAccountBalances && txn.subAccountBalances[currentAccountFilter]) !== undefined ? txn.subAccountBalances[currentAccountFilter] : 0;
                            return `
                                <span class="text-xs font-black text-blue-600 dark:text-blue-400 bg-blue-50 dark:bg-blue-500/10 px-2 py-0.5 rounded-md border border-blue-200 dark:border-blue-500/20 w-full flex justify-between items-center h-[22px]">
                                    <span>Bal: ₹${accBal.toLocaleString('en-IN')}</span>
                                    ${delta !== 0 ? `<span class="text-[9px] font-bold ${delta > 0 ? 'text-emerald-500' : 'text-rose-500'}">(${delta > 0 ? '+' : ''}${delta.toLocaleString('en-IN')})</span>` : '<span></span>'}
                                </span>
                            `;
                        })() : `
                            <span class="text-xs font-black text-emerald-600 bg-emerald-50 dark:bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-100 dark:border-emerald-500/20 w-full flex justify-between items-center h-[22px]">
                                <span>C: ${window.isAllTimeSearchMode ? '—' : '₹' + (txn.runningCash || 0).toLocaleString('en-IN')}</span>
                                ${!window.isAllTimeSearchMode && showBalanceDiff && txn.cashDiff !== undefined && txn.cashDiff !== 0 ? `<span class="text-[9px] font-bold ${txn.cashDiff > 0 ? 'text-emerald-500' : 'text-rose-500'}">(${txn.cashDiff > 0 ? '+' : ''}${txn.cashDiff.toLocaleString('en-IN')})</span>` : '<span></span>'}
                            </span>
                            <span onclick="${window.isAllTimeSearchMode ? '' : `window.showOnlineBreakdown(${JSON.stringify(txn.breakdown || {}).replace(/"/g, '&quot;')})`}" class="text-xs font-black text-blue-600 bg-blue-50 dark:bg-blue-500/10 px-2 py-0.5 rounded border border-blue-100 dark:border-blue-500/20 w-full flex justify-between items-center h-[22px] ${window.isAllTimeSearchMode ? '' : 'cursor-pointer hover:bg-blue-100 dark:hover:bg-blue-500/20 transition-colors'}" title="${window.isAllTimeSearchMode ? '' : 'Click to view breakdown'}">
                                <span>O: ${window.isAllTimeSearchMode ? '—' : '₹' + (txn.runningOnline || 0).toLocaleString('en-IN')}</span>
                                ${!window.isAllTimeSearchMode && showBalanceDiff && txn.onlineDiff !== undefined && txn.onlineDiff !== 0 ? `<span class="text-[9px] font-bold ${txn.onlineDiff > 0 ? 'text-blue-500' : 'text-rose-500'}">(${txn.onlineDiff > 0 ? '+' : ''}${txn.onlineDiff.toLocaleString('en-IN')})</span>` : '<span></span>'}
                            </span>
                        `}
                    </div>
                </td>
                <td class="px-1 py-1">
                    <div class="flex flex-col gap-0.5 w-full min-w-[92px] max-w-[115px] mx-auto">
                        ${(() => {
                            const rawUser = txn.enteredBy || (safeType === 'GOLD_SIP' ? 'Auto System' : 'NA');
                            const rawRole = String(txn.enteredRole || (safeType === 'GOLD_SIP' ? 'system' : '')).toLowerCase();
                            const roleDisplay = rawRole === 'admin' ? 'Admin' : (rawRole === 'user' ? 'User' : (rawRole === 'system' ? 'System' : 'NA'));
                            const roleClasses = rawRole === 'admin'
                                ? 'bg-purple-50 dark:bg-purple-500/15 border-purple-200 dark:border-purple-500/30 text-purple-700 dark:text-purple-300'
                                : (rawRole === 'user'
                                    ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30 text-amber-700 dark:text-amber-300'
                                    : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700/50 text-slate-400');
                            const userDisplay = rawUser === 'NA' ? 'NA' : String(rawUser).replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
                            const safeTitle = String(userDisplay).replace(/"/g, '&quot;');
                            return `
                                <div class="flex items-center justify-center px-1.5 py-0.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/50 w-full h-[22px]" title="${safeTitle}">
                                    <span class="text-[10px] font-bold ${rawUser === 'NA' ? 'text-slate-400' : 'text-slate-700 dark:text-slate-200'} truncate w-full text-center">${userDisplay}</span>
                                </div>
                                <div class="flex items-center justify-center px-1.5 py-0.5 rounded-md border w-full h-[22px] ${roleClasses}">
                                    <span class="text-[9px] font-black uppercase tracking-wider truncate w-full text-center">${roleDisplay}</span>
                                </div>
                            `;
                        })()}
                    </div>
                </td>
                <td class="px-1 py-1">
                    <div class="flex flex-col gap-0.5 w-[66px] mx-auto opacity-100 lg:opacity-20 lg:group-hover:opacity-100 transition-opacity">
                        <button class="edit-txn-btn flex items-center justify-center px-1 py-0.5 rounded-md bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20 text-blue-700 dark:text-blue-400 w-full h-[22px] hover:bg-blue-500 hover:text-white dark:hover:bg-blue-500 dark:hover:text-white transition-colors" data-id="${txn.id}">
                            <span class="text-[9px] font-black uppercase tracking-widest flex items-center gap-1"><span class="material-symbols-outlined text-[10px]">edit</span> Edit</span>
                        </button>
                        <button class="delete-txn-btn flex items-center justify-center px-1 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/20 text-rose-700 dark:text-rose-400 w-full h-[22px] hover:bg-rose-500 hover:text-white dark:hover:bg-rose-500 dark:hover:text-white transition-colors" data-id="${txn.id}">
                            <span class="text-[9px] font-black uppercase tracking-widest flex items-center gap-1"><span class="material-symbols-outlined text-[10px]">delete</span> Delete</span>
                        </button>
                    </div>
                </td>
            `;
            rowsFrag.appendChild(tr);
            } catch (rowErr) {
                console.error('[DailyTxn] Skipped malformed txn row:', txn && txn.id, rowErr);
            }
        });
        tableBody.appendChild(rowsFrag);

        if (!window.isAllTimeSearchMode) {
            // Add Opening Balance Row at the bottom
            const opRow = document.createElement('tr');
            opRow.className = 'bg-slate-50/50 dark:bg-white/5 border-t border-slate-200 dark:border-white/10';
            if (isAccFilter) {
                const accOp = (window._onlineBreakdown && window._onlineBreakdown.opening && window._onlineBreakdown.opening[currentAccountFilter] !== undefined ? window._onlineBreakdown.opening[currentAccountFilter] : null) ??
                              (window._roinetBreakdown && window._roinetBreakdown.opening && window._roinetBreakdown.opening[currentAccountFilter] !== undefined ? window._roinetBreakdown.opening[currentAccountFilter] : null) ??
                              (window._cgbBreakdown && window._cgbBreakdown.opening && window._cgbBreakdown.opening[currentAccountFilter] !== undefined ? window._cgbBreakdown.opening[currentAccountFilter] : null) ??
                              (currentAccountFilter === 'crgb' && window._crgbBreakdown?.opening !== undefined ? (window._crgbBreakdown.opening.total ?? window._crgbBreakdown.opening) : null) ?? 0;
                const accLabel = accDisplayNames[currentAccountFilter] || currentAccountFilter;
                opRow.innerHTML = `
                    <td class="checking-col-cell ${window.isCheckingMode ? '' : 'hidden'}"></td>
                    <td class="px-1.5 py-1.5 text-center" colspan="5"><span class="text-[10px] font-black uppercase text-slate-400 tracking-widest">Opening Balance for ${accLabel} on ${currentSelectedDate}</span></td>
                    <td class="px-1.5 py-1.5 text-right font-black text-slate-400 text-[10px]" colspan="2">Starting Balance:</td>
                    <td class="px-1.5 py-1.5 text-right">
                        <div class="flex flex-col items-center justify-center gap-1 min-w-[100px]">
                                <span class="text-[10px] font-black text-blue-600 dark:text-blue-400 px-2 py-0.5 rounded border border-blue-500/20 w-full flex justify-between items-center bg-blue-50/50 dark:bg-blue-500/10">
                                    <span>${accLabel}: ₹${accOp.toLocaleString('en-IN')}</span>
                                </span>
                            </div>
                        </td>
                        <td class="px-1 py-1"></td>
                        <td class="px-1.5 py-1.5 text-center"><span class="material-symbols-outlined text-slate-300 text-sm">start</span></td>
                `;
            } else {
                opRow.innerHTML = `
                    <td class="checking-col-cell ${window.isCheckingMode ? '' : 'hidden'}"></td>
                    <td class="px-1.5 py-1.5 text-center" colspan="5"><span class="text-[10px] font-black uppercase text-slate-400 tracking-widest">Opening Balance for ${currentSelectedDate}</span></td>
                    <td class="px-1.5 py-1.5 text-right font-black text-slate-400 text-[10px]" colspan="2">Starting Balances:</td>
                    <td class="px-1.5 py-1.5 text-right">
                        <div class="flex flex-col items-center justify-center gap-1 min-w-[100px]">
                            <span class="text-[10px] font-black text-emerald-500/70 px-2 py-0.5 rounded border border-emerald-500/10 w-full flex justify-between items-center">
                                <span>C: ₹${currentStartCash.toLocaleString('en-IN')}</span>
                            </span>
                                <span class="text-[10px] font-black text-blue-500/70 px-2 py-0.5 rounded border border-blue-500/10 w-full flex justify-between items-center">
                                    <span>O: ₹${currentStartOnline.toLocaleString('en-IN')}</span>
                                </span>
                            </div>
                        </td>
                        <td class="px-1 py-1"></td>
                        <td class="px-1.5 py-1.5 text-center"><span class="material-symbols-outlined text-slate-300 text-sm">start</span></td>
                `;
            }
            tableBody.appendChild(opRow);
        }

        currentTxnsForDownload = [...txnsToRender];

        // Update filter total footer
        const filterTfoot = document.getElementById('txn-filter-tfoot');
        const filterTotalLabel = document.getElementById('filter-total-label');
        const filterTotalCount = document.getElementById('filter-total-count');
        const filterTotalAmount = document.getElementById('filter-total-amount');
        const filterTotalCharges = document.getElementById('filter-total-charges');

        const isFiltered = currentTxnFilter !== 'ALL';
        if (filterTfoot) {
            if (isFiltered) {
                const filtTotal = txnsToRender.reduce((s, t) => s + parseFloat(t.amount || 0), 0);
                const filtCharges = txnsToRender.reduce((s, t) => s + parseFloat(t.charges || 0), 0);
                const filtLabel = MASTER_TXN_TYPES.find(c => c.type === currentTxnFilter);
                if (filterTotalLabel) filterTotalLabel.textContent = (filtLabel ? filtLabel.label : currentTxnFilter) + ' Total';
                if (filterTotalCount) filterTotalCount.textContent = txnsToRender.length + ' rows';
                if (filterTotalAmount) filterTotalAmount.textContent = '₹' + filtTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 });
                if (filterTotalCharges) filterTotalCharges.textContent = 'F: ₹' + filtCharges.toLocaleString('en-IN', { maximumFractionDigits: 0 });
                filterTfoot.classList.remove('hidden');
            } else {
                filterTfoot.classList.add('hidden');
            }
        }

        // Update account ledger summary bar & balance column header
        const balColHeader = document.getElementById('balance-col-header');
        if (balColHeader) {
            if (isAccFilter) {
                balColHeader.textContent = (accDisplayNames[currentAccountFilter] || 'Account') + ' Bal';
                balColHeader.style.removeProperty('display');
            } else {
                balColHeader.textContent = 'Balance (C/O)';
            }
        }

        const accLedgerBar = document.getElementById('account-ledger-summary-bar');
        const accLedgerTitle = document.getElementById('acc-ledger-title');
        const accLedgerCount = document.getElementById('acc-ledger-count');
        const accLedgerOpening = document.getElementById('acc-ledger-opening');
        const accLedgerCredit = document.getElementById('acc-ledger-credit');
        const accLedgerDebit = document.getElementById('acc-ledger-debit');
        const accLedgerClosing = document.getElementById('acc-ledger-closing');

        if (accLedgerBar) {
            if (isAccFilter) {
                const accDayTxns = txns.filter(t => t.subAccountDeltas && Math.abs(t.subAccountDeltas[currentAccountFilter] || 0) > 0);
                const totalCredit = accDayTxns.reduce((sum, t) => sum + ((t.subAccountDeltas && t.subAccountDeltas[currentAccountFilter] > 0) ? t.subAccountDeltas[currentAccountFilter] : 0), 0);
                const totalDebit = accDayTxns.reduce((sum, t) => sum + ((t.subAccountDeltas && t.subAccountDeltas[currentAccountFilter] < 0) ? Math.abs(t.subAccountDeltas[currentAccountFilter]) : 0), 0);
                const opBal = (window._onlineBreakdown && window._onlineBreakdown.opening && window._onlineBreakdown.opening[currentAccountFilter] !== undefined ? window._onlineBreakdown.opening[currentAccountFilter] : null) ??
                              (window._roinetBreakdown && window._roinetBreakdown.opening && window._roinetBreakdown.opening[currentAccountFilter] !== undefined ? window._roinetBreakdown.opening[currentAccountFilter] : null) ??
                              (window._cgbBreakdown && window._cgbBreakdown.opening && window._cgbBreakdown.opening[currentAccountFilter] !== undefined ? window._cgbBreakdown.opening[currentAccountFilter] : null) ??
                              (currentAccountFilter === 'crgb' && window._crgbBreakdown?.opening !== undefined ? (window._crgbBreakdown.opening.total ?? window._crgbBreakdown.opening) : null) ?? 0;
                const clBal = (window._onlineBreakdown && window._onlineBreakdown.closing && window._onlineBreakdown.closing[currentAccountFilter] !== undefined ? window._onlineBreakdown.closing[currentAccountFilter] : null) ??
                              (window._roinetBreakdown && window._roinetBreakdown.closing && window._roinetBreakdown.closing[currentAccountFilter] !== undefined ? window._roinetBreakdown.closing[currentAccountFilter] : null) ??
                              (window._cgbBreakdown && window._cgbBreakdown.closing && window._cgbBreakdown.closing[currentAccountFilter] !== undefined ? window._cgbBreakdown.closing[currentAccountFilter] : null) ??
                              (currentAccountFilter === 'crgb' && window._crgbBreakdown?.closing !== undefined ? (window._crgbBreakdown.closing.total ?? window._crgbBreakdown.closing) : null) ??
                              (opBal + totalCredit - totalDebit);

                const accName = accDisplayNames[currentAccountFilter] || currentAccountFilter;
                if (accLedgerTitle) accLedgerTitle.textContent = `${accName} Ledger`;
                if (accLedgerCount) accLedgerCount.textContent = `${txnsToRender.length} rows`;
                if (accLedgerOpening) accLedgerOpening.textContent = `₹ ${opBal.toLocaleString('en-IN')}`;
                if (accLedgerCredit) accLedgerCredit.textContent = `+₹ ${totalCredit.toLocaleString('en-IN')}`;
                if (accLedgerDebit) accLedgerDebit.textContent = `-₹ ${totalDebit.toLocaleString('en-IN')}`;
                if (accLedgerClosing) accLedgerClosing.textContent = `₹ ${clBal.toLocaleString('en-IN')}`;

                accLedgerBar.classList.remove('hidden');
            } else {
                accLedgerBar.classList.add('hidden');
            }
        }

        document.querySelectorAll('.edit-txn-btn').forEach(btn => {
            btn.onclick = async () => {
                const txn = allTxnsForDate.find(t => t.id === btn.dataset.id);
                if (txn) {
                    const txnType = document.getElementById('txn-type');
                    const txnAmount = document.getElementById('txn-amount');
                    const txnCharges = document.getElementById('txn-charges');
                    const txnQuantity = document.getElementById('txn-quantity');
                    const txnLaminationSize = document.getElementById('txn-lamination-size');
                    const txnNote = document.getElementById('txn-note');
                    const txnRemark = document.getElementById('txn-remark');
                    const txnExpenseType = document.getElementById('txn-expense-type');
                    const txnAddress = document.getElementById('txn-address');
                    const txnLoanCompany = document.getElementById('txn-loan-company');
                    const txnConditional = document.getElementById('txn-conditional');
                    const txnProvider = document.getElementById('txn-provider');
                    const txnRemaining = document.getElementById('txn-remaining');
                    const txnBank = document.getElementById('txn-bank');
                    const txnChargesType = document.getElementById('txn-charges-type');
                    const txnMethod = document.getElementById('txn-method');
                    const txnReason = document.getElementById('txn-reason');

                    editingTxnId = txn.id;
                    editingTxnTimestamp = txn.timestamp || null;
                    if (txnEditDate && editDateContainer) {
                        txnEditDate.value = txn.date || '';
                        editDateContainer.classList.remove('hidden');
                    }
                    if (txnEditTime && editTimeContainer) {
                        if (txn.timestamp && txn.timestamp.seconds) {
                            const d = new Date(txn.timestamp.seconds * 1000);
                            const hh = String(d.getHours()).padStart(2, '0');
                            const mm = String(d.getMinutes()).padStart(2, '0');
                            txnEditTime.value = `${hh}:${mm}`;
                        } else {
                            txnEditTime.value = '';
                        }
                        editTimeContainer.classList.remove('hidden');
                    }
                    const isEmiEditRow = ['EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_DISBURSEMENT', 'EMI_REVERSAL'].includes(txn.type);
                    if (txnType) {
                        txnType.querySelectorAll('option[data-emi-type="true"]').forEach(opt => {
                            const matchOpt = isEmiEditRow && opt.value === txn.type;
                            opt.classList.toggle('hidden', !matchOpt);
                            opt.disabled = !matchOpt;
                        });
                        txnType.value = txn.type;
                        txnType.disabled = isEmiEditRow;
                    }
                    if (typeof updateConditionalField === 'function') updateConditionalField();
                    if (txnAmount) txnAmount.value = txn.amount;
                    if (txnCharges) txnCharges.value = txn.charges;
                    if (txnQuantity) txnQuantity.value = txn.pages || '';
                    if (txnLaminationSize && txn.laminationSize) txnLaminationSize.value = txn.laminationSize;
                    if (txnNote) txnNote.value = txn.note || txn.customerName || '';
                    if (txnRemark) txnRemark.value = txn.remark || '';
                    if (txn.type === 'DAILY_EXPENSE' && txnExpenseType) txnExpenseType.value = txn.note;
                    if (txn.type === 'PENDING_ADD' && txnPendingCustomerSelect) {
                        populatePendingAddCustomerDropdown();
                        const noteTrimmed = (txn.note || txn.customerName || '').trim();
                        const matchCust = _allPendingCustomersList.find(c => c.name.toLowerCase() === noteTrimmed.toLowerCase());
                        if (matchCust) {
                            txnPendingCustomerSelect.value = matchCust.name;
                            if (txnNote) {
                                txnNote.value = matchCust.name;
                                txnNote.classList.add('hidden');
                            }
                        } else {
                            txnPendingCustomerSelect.value = '__NEW__';
                            if (txnNote) {
                                txnNote.value = noteTrimmed;
                                txnNote.classList.remove('hidden');
                            }
                        }
                    }
                    if (txn.type === 'CREDIT_GIVEN' && txnCreditCustomerSelect) {
                        await populateCreditCustomerDropdown();
                        const noteTrimmed = (txn.note || txn.customerName || '').trim();
                        const matchCust = _creditBookCustomersList.find(c => c.name.toLowerCase() === noteTrimmed.toLowerCase());
                        if (matchCust) {
                            txnCreditCustomerSelect.value = matchCust.name;
                            if (txnNote) {
                                txnNote.value = matchCust.name;
                                txnNote.classList.add('hidden');
                            }
                        } else {
                            txnCreditCustomerSelect.value = '__NEW__';
                            if (txnNote) {
                                txnNote.value = noteTrimmed;
                                txnNote.classList.remove('hidden');
                            }
                        }
                    }
                    if (txnAddress) txnAddress.value = txn.address || '';
                    if (txnVillageId) txnVillageId.value = txn.villageId || '';
                    if (customVillageSearch) {
                        const masterMatch = txn.villageId ? _activeMasterVillages.find(v => String(v.id) === String(txn.villageId)) : null;
                        if (masterMatch) {
                            customVillageSearch.value = masterMatch.name;
                            if (txnAddress) txnAddress.value = masterMatch.name;
                        } else {
                            customVillageSearch.value = txn.address || '';
                        }
                    }
                    if (txnLoanCompany) txnLoanCompany.value = txn.loanCompany || '';
                    if (txnConditional) txnConditional.value = txn.extraDetails || '';
                    const editAccNumber = document.getElementById('txn-acc-number');
                    if (editAccNumber) editAccNumber.value = txn.accountNumber || '';
                    const editAccMobile = document.getElementById('txn-acc-mobile');
                    if (editAccMobile) editAccMobile.value = txn.mobileNumber || '';
                    const editAccDob = document.getElementById('txn-acc-dob');
                    if (editAccDob) editAccDob.value = txn.dob || '';
                    const editAccType = document.getElementById('txn-acc-type');
                    if (editAccType) editAccType.value = txn.accountType || 'Savings';
                    const editAccNominee = document.getElementById('txn-acc-nominee');
                    if (editAccNominee) editAccNominee.value = txn.nomineeName || '';
                    const editAccRef = document.getElementById('txn-acc-ref');
                    if (editAccRef) editAccRef.value = txn.idReference || '';
                    if (['QR_WITHDRAWAL', 'ONLINE_EXCHANGE', 'CSP_WALLET_LOAD'].includes(txn.type)) {
                        if (txnProvider) txnProvider.value = txn.paymentApp || txn.depositBy || '';
                        const txnQrWallet = document.getElementById('txn-qr-wallet');
                        if (txnQrWallet) txnQrWallet.value = txn.provider || '';
                    } else if (isEmiEditRow) {
                        const rawProv = String(txn.provider || '').toLowerCase();
                        const rawDep = String(txn.depositBy || '').toLowerCase();
                        const rawChg = String(txn.chargesType || '').toLowerCase();
                        const isOnlineEmi = rawProv === 'online' || rawDep.includes('online(') || rawChg === 'online';
                        if (txnProvider) txnProvider.value = isOnlineEmi ? 'Online' : 'Cash';
                        if (typeof updateConditionalField === 'function') updateConditionalField();
                        if (txnDepositBy) {
                            txnDepositBy.value = isOnlineEmi ? (txn.depositBy || txn.bankName || 'online(shop)') : '';
                        }
                    } else {
                        if (txnProvider) {
                        let p = txn.provider || '';
                        if (p === 'Crgb Bc' || p === 'CRGB BC' || p === 'Crgb bc') p = 'Cgb Bc(Parsu)';
                        txnProvider.value = p;
                    }
                    }
                    if (txnReason && txn.reason) txnReason.value = txn.reason;
                    if (txnDepositBy) {
                        if (txn.type === 'GOLD_SIP') {
                            txnDepositBy.value = txn.depositBy || 'online(shop)';
                        } else if (txn.depositBy && txn.depositBy.trim().toLowerCase() === 'cash') {
                            txnDepositBy.value = 'Cash';
                        } else {
                            txnDepositBy.value = txn.depositBy || '';
                        }
                    }
                    if (txnReceivedIn) txnReceivedIn.value = txn.receivedIn || '';
                    const editTxnChargesAccount = document.getElementById('txn-charges-account');
                    if (editTxnChargesAccount) {
                        editTxnChargesAccount.value = txn.chargesAccount || (txn.chargesType === 'Online' && !(['DEPOSIT', 'WITHDRAWAL', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'QR_WITHDRAWAL', 'SETTLEMENT'].includes(txn.type) || (['CUST_MONEY_IN', 'CUST_MONEY_OUT', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'JIO_TOPUP', 'DAILY_EXPENSE'].includes(txn.type) && txn.provider === 'Online')) ? txn.depositBy : '') || '';
                    }
                    if (txnRemaining) txnRemaining.value = txn.remainingAmount || '';
                    if (txnBank) txnBank.value = txn.bankName || '';
                    if (window.updateTxnBankInputLogo) window.updateTxnBankInputLogo();
                    const txnBankSelect = document.getElementById('txn-bank-select');
                    if (txnBankSelect) txnBankSelect.value = txn.bankName || '';
                    if (typeof window.updateCustomBankSelectDisplay === 'function') {
                        window.updateCustomBankSelectDisplay(txn.bankName || '');
                    }

                    if (txnOriginalPendingId) txnOriginalPendingId.value = txn.originalPendingId || txn.pendingRefId || '';
                    if (txnPendingSelect) txnPendingSelect.value = txn.originalPendingId || txn.pendingRefId || '';
                    if (txnChargesType) txnChargesType.value = txn.chargesType || 'Cash';
                    if (txnMethod && txn.method) txnMethod.value = txn.method;
                    if (typeof updateConditionalField === 'function') updateConditionalField();

                    if (form) {
                        if (typeof applyDailyTxnAddEntryLock === 'function') {
                            applyDailyTxnAddEntryLock(currentSelectedDate);
                        }
                        const submitBtn = form.querySelector('button[type="submit"]');
                        if (submitBtn) {
                            submitBtn.innerHTML = '<span class="material-symbols-outlined">edit</span> Update Transaction';
                            submitBtn.classList.remove('bg-primary');
                            submitBtn.classList.add('bg-amber-500');
                        }
                        form.scrollIntoView({ behavior: 'smooth' });
                    }
                }
            };
        });

        document.querySelectorAll('.delete-txn-btn').forEach(btn => {
            btn.onclick = () => {
                if (typeof showDeleteModal === 'function') showDeleteModal(btn.dataset.id);
            };
        });

        const CHECKBOX_ON_CLS = 'check-toggle-btn size-6 rounded border flex items-center justify-center transition-all bg-emerald-500 border-emerald-500 text-white shadow-sm shadow-emerald-500/20';
        const CHECKBOX_OFF_CLS = 'check-toggle-btn size-6 rounded border flex items-center justify-center transition-all bg-slate-50 dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-transparent hover:border-emerald-500 hover:text-emerald-500/30';
        if (!window._pendingCheckLocks) window._pendingCheckLocks = new Map();

        const setCheckBtnState = (btn, checked, checkedAtVal = null, markPendingLock = false) => {
            if (!btn) return;
            const isCh = Boolean(checked);
            const txnId = btn.dataset.id;
            if (markPendingLock && txnId) {
                window._pendingCheckLocks.set(String(txnId), { checked: isCh, expiresAt: Date.now() + 2000 });
            }
            btn.dataset.checked = isCh ? 'true' : 'false';
            btn.className = isCh ? CHECKBOX_ON_CLS : CHECKBOX_OFF_CLS;
            const tr = btn.closest('tr');
            if (tr) {
                if (isCh && window.isCheckingMode) {
                    tr.classList.add('bg-emerald-50/50', 'dark:bg-emerald-500/5', 'border-l-2', 'border-emerald-500');
                } else {
                    tr.classList.remove('bg-emerald-50/50', 'dark:bg-emerald-500/5', 'border-l-2', 'border-emerald-500');
                }
            }
            [allTxnsForDate, window.allTxnsForDate].forEach(arr => {
                const item = Array.isArray(arr) ? arr.find(t => String(t.id) === String(txnId)) : null;
                if (item) {
                    item.checked = isCh;
                    item.checkedAt = isCh ? (checkedAtVal || item.checkedAt || new Date().toISOString()) : null;
                }
            });
        };
        window._setCheckBtnState = setCheckBtnState;

        document.querySelectorAll('.check-toggle-btn').forEach(btn => {
            btn.onclick = async () => {
                const txnId = btn.dataset.id;
                const isChecked = btn.dataset.checked === 'true';
                const nextChecked = !isChecked;
                const nextCheckedAt = nextChecked ? new Date().toISOString() : null;

                // Instant optimistic UI update without waiting for full table rebuild
                setCheckBtnState(btn, nextChecked, nextCheckedAt, true);
                if (typeof window.applyDailyTxnFilters === 'function') {
                    window.applyDailyTxnFilters();
                }

                try {
                    await updateDoc(doc(db, 'daily_transactions', txnId), {
                        checked: nextChecked,
                        checkedAt: nextCheckedAt
                    });
                } catch (err) {
                    console.error("Error updating checking mode:", err);
                    window._pendingCheckLocks?.delete(String(txnId));
                    setCheckBtnState(btn, isChecked, null, false);
                    if (typeof window.applyDailyTxnFilters === 'function') {
                        window.applyDailyTxnFilters();
                    }
                }
            };
        });
        
        // Re-apply filters if checking mode is active
        if (typeof window.applyDailyTxnFilters === 'function') {
            window.applyDailyTxnFilters();
        }
    };

    // Setup Firestore Listener and Load initial data
    let loadTxnSeq = 0;
    let hasRenderedInitialTxns = false;
    let lastRenderedCoreSig = null;
    const buildTxnCoreSig = (scopeKey, list) => {
        const normalized = (Array.isArray(list) ? list : []).map(t => {
            const copy = { ...t };
            delete copy.checked;
            delete copy.checkedAt;
            return copy;
        }).sort((a, b) => String(a.id || '').localeCompare(String(b.id || '')));
        return `${scopeKey}::${JSON.stringify(normalized)}`;
    };
    const syncCheckboxStatesOnly = (txns) => {
        const locks = window._pendingCheckLocks;
        const now = Date.now();
        const byId = new Map();
        txns.forEach(t => {
            const idStr = String(t.id);
            const lock = locks ? locks.get(idStr) : null;
            if (lock && lock.expiresAt > now) {
                t.checked = lock.checked;
            } else if (lock) {
                locks.delete(idStr);
            }
            byId.set(idStr, t);
        });
        allTxnsForDate = txns;
        window.allTxnsForDate = txns;
        document.querySelectorAll('.check-toggle-btn').forEach(btn => {
            const txn = byId.get(String(btn.dataset.id));
            if (txn && typeof window._setCheckBtnState === 'function') {
                window._setCheckBtnState(btn, Boolean(txn.checked), txn.checkedAt || null, false);
            }
        });
        if (typeof window.applyDailyTxnFilters === 'function') {
            window.applyDailyTxnFilters();
        }
    };
    const loadTransactions = (date) => {
        try {
            if (unsubscribe) unsubscribe();
            loadTxnSeq++;
            lastRenderedCoreSig = null;
            currentSelectedDate = date;
            if (typeof applyDailyTxnAddEntryLock === 'function') {
                applyDailyTxnAddEntryLock(date);
            }

            const displayDate = new Date(date).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
            if (txnDateText) txnDateText.innerText = displayDate;

            // Only reset balances when switching dates after initial load (avoids initial ₹0 flash)
            if (hasRenderedInitialTxns) {
                updateDailyBalances(date, [], { skipLowCashCheck: true });
            }

            const dateQueries = getPossibleDateFormats(date);
            console.log("Querying transactions for formats:", dateQueries);

            const setTxnCenterLoading = (show, title = 'Fetching Transactions', subtitle = 'Please wait while we sync with database...') => {
                const overlay = document.getElementById('txn-center-loading-overlay');
                const titleEl = document.getElementById('txn-loading-title');
                const subEl = document.getElementById('txn-loading-subtitle');
                if (!overlay) return;
                if (titleEl && title) titleEl.textContent = title;
                if (subEl && subtitle) subEl.textContent = subtitle;
                if (show) {
                    overlay.classList.remove('hidden');
                    overlay.classList.add('flex');
                } else {
                    overlay.classList.add('hidden');
                    overlay.classList.remove('flex');
                }
            };
            window.setTxnCenterLoading = setTxnCenterLoading;

            const tableBody = document.getElementById('daily-txn-table-body');
            setTxnCenterLoading(true, 'Fetching Transactions', 'Please wait while we sync with database...');

            const txnCollection = collection(db, 'daily_transactions');
            const q = query(txnCollection, where('date', 'in', dateQueries));

            unsubscribe = onSnapshot(q, async (snapshot) => {
                const mySeq = ++loadTxnSeq;
                console.log('Snapshot received for ' + date + ', docs:', snapshot.size);
                if (!tableBody) return;

                let txns = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

                // Fast path: if only Checking Mode checkbox fields (checked/checkedAt) changed, update buttons in place with zero table/card refresh
                const coreSig = buildTxnCoreSig(`DAY:${date}`, txns);
                if (hasRenderedInitialTxns && lastRenderedCoreSig === coreSig) {
                    syncCheckboxStatesOnly(txns);
                    if (typeof window.setTxnCenterLoading === 'function') window.setTxnCenterLoading(false);
                    return;
                }

                // AUTO GOLD SIP LOGIC - Safe, Deduplicated, Single Execution
                const nowObj = new Date();
                const todayStr = `${nowObj.getFullYear()}-${String(nowObj.getMonth() + 1).padStart(2, '0')}-${String(nowObj.getDate()).padStart(2, '0')}`;

                // 1. Auto cleanup: If this date already has multiple Gold SIPs, keep the first and delete duplicates
                const goldSipTxns = txns.filter(t => t.type === 'GOLD_SIP');
                if (!snapshot.metadata?.fromCache && goldSipTxns.length > 1) {
                    console.warn(`[AutoGoldSIP] Found ${goldSipTxns.length} duplicate Gold SIPs for date ${date}. Removing extras...`);
                    for (let i = 1; i < goldSipTxns.length; i++) {
                        deleteDoc(doc(db, 'daily_transactions', goldSipTxns[i].id)).catch(err => console.warn('Failed to delete duplicate gold sip:', err));
                    }
                }

                // 2. Creation logic: Only for today's date after server confirmation
                if (date === todayStr && !snapshot.metadata?.fromCache) {
                    const isGoldSipEnabled = localStorage.getItem('gold_sip_enabled') !== 'false';
                    const hasGoldSip = goldSipTxns.length > 0;
                    const goldSipDocId = `auto_gold_sip_${todayStr}`;
                    const alreadyProcessedLocally = localStorage.getItem('gold_sip_created_' + todayStr) === 'true';

                    if (isGoldSipEnabled && !hasGoldSip && !window._goldSipInFlight && !alreadyProcessedLocally) {
                        window._goldSipInFlight = true;
                        localStorage.setItem('gold_sip_created_' + todayStr, 'true');

                        const configuredAmount = parseFloat(localStorage.getItem('gold_sip_amount') || '206') || 206;
                        const configuredAccount = localStorage.getItem('gold_sip_account') || 'online(shop)';
                        const newTxn = {
                            type: 'GOLD_SIP',
                            amount: configuredAmount,
                            charges: 0,
                            chargesType: 'Online',
                            depositBy: configuredAccount,
                            provider: configuredAccount,
                            note: 'Auto Daily Deduction',
                            address: '',
                            extraDetails: '',
                            remainingAmount: 0,
                            bankName: '',
                            enteredBy: 'Auto System',
                            enteredRole: 'system',
                            date: todayStr,
                            timestamp: { seconds: Math.floor(new Date().setHours(0, 0, 0, 0) / 1000) + 60, nanoseconds: 0 }
                        };

                        // Use deterministic document ID (auto_gold_sip_YYYY-MM-DD) so concurrent tabs/devices can NEVER duplicate!
                        setDoc(doc(db, 'daily_transactions', goldSipDocId), newTxn)
                            .then(() => {
                                console.log(`[AutoGoldSIP] Successfully created single Gold SIP document: ${goldSipDocId}`);
                            })
                            .catch(e => {
                                console.error("Auto Gold SIP error:", e);
                                window._goldSipInFlight = false;
                                localStorage.removeItem('gold_sip_created_' + todayStr);
                            });
                    }
                }

                // Wait briefly for initial _entriesCache load before running opening-balance lookback
                if ((!window._entriesCache || window._entriesCache.length === 0) && window._entriesFirstLoadPromise) {
                    await Promise.race([
                        window._entriesFirstLoadPromise,
                        new Promise(r => setTimeout(r, 1500))
                    ]);
                    if (mySeq !== loadTxnSeq) return;
                }

                let startCash = 0;
                let startOnline = 0;
                let entryData = {};

                // CORRECT: Always look for the entry from the PREVIOUS day, never today
                const normDate = (dStr) => {
                    if (!dStr) return 0;
                    if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                        const [y2, m2, d2] = dStr.split('-').map(Number);
                        return new Date(y2, m2 - 1, d2).getTime();
                    }
                    const parsed = new Date(dStr);
                    return isNaN(parsed) ? 0 : new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
                };
                const selectedTime = normDate(date);
                const allEntries = [...(window._entriesCache || [])];

                if (allEntries.length > 0) {
                    allEntries.sort((a, b) => normDate(b.date) - normDate(a.date));
                    const prevEntry = allEntries.find(e => normDate(e.date) < selectedTime);
                    if (prevEntry) {
                        entryData = prevEntry;
                        console.log(`[Lookback] loadTransactions: found ${prevEntry.date} for ${date}`);
                    }
                }

                // Fallback: Direct Firestore query for previous day
                if (!entryData.date) {
                    const [y, m, d] = date.split('-').map(Number);
                    let lookBackDate = new Date(y, m - 1, d);
                    for (let i = 0; i < 7; i++) {
                        lookBackDate.setDate(lookBackDate.getDate() - 1);
                        const lbStr = lookBackDate.getFullYear() + '-' + String(lookBackDate.getMonth() + 1).padStart(2, '0') + '-' + String(lookBackDate.getDate()).padStart(2, '0');
                        const lbQueries = getPossibleDateFormats(lbStr);
                        const lbSnap = await getDocs(query(collection(db, "entries"), where("date", "in", lbQueries)));
                        if (mySeq !== loadTxnSeq) return;
                        if (!lbSnap.empty) {
                            entryData = lbSnap.docs[0].data();
                            console.log("Table Start Balances: Auto-carried from " + lbStr);
                            break;
                        }
                    }
                }

                let startCurBank = 0, startCurRoinet = 0, startCurJio = 0, startCurCrgb = 0, startCurPending = 0;

                const getOnlineDest = (prov) => {
                    const lower = (prov || '').toLowerCase();
                    if (lower.includes('parsu')) return 'online_p1';
                    if (lower.includes('shop')) return 'online_p2';
                    if (lower.includes('dalai')) return 'online_p3';
                    return 'other';
                };

                let yesterdayWithdrawalCash = 0;
                let yesterdayWithdrawalsOnline = 0;
                const yesterdaySubWithdrawals = {};

                const isFromJune30_2026 = selectedTime >= new Date('2026-06-30').getTime();

                if (isFromJune30_2026 && entryData && entryData.date) {
                    const dateQueriesYestTxn = getPossibleDateFormats(entryData.date);
                    const qYestTxn = query(collection(db, "daily_transactions"), where("date", "in", dateQueriesYestTxn));
                    const yestTxnSnap = await getDocs(qYestTxn);
                    yestTxnSnap.forEach(doc => {
                        const t = doc.data();
                        if (t.type === 'SHARE_WITHDRAWN') {
                            const amt = parseFloat(t.amount || 0);
                            if ((t.provider || '').trim().toLowerCase() === 'cash') {
                                yesterdayWithdrawalCash += amt;
                            } else {
                                yesterdayWithdrawalsOnline += amt;
                                const dest = getOnlineDest(t.depositBy);
                                yesterdaySubWithdrawals[dest] = (yesterdaySubWithdrawals[dest] || 0) + amt;
                            }
                        }
                    });
                }

                let startOnlineP1 = 0;
                let startOnlineP2 = 0;
                let startOnlineP3 = 0;
                let startOther = 0;
                let startRoinet1 = 0;
                let startRoinet2 = 0;
                let startAirtel1 = 0;
                let startAirtel2 = 0;
                let startSpice = 0;
                let startCgb1 = 0;
                let startCgb2 = 0;

                if (entryData.details) {
                    const d = entryData.details;
                    startCash = parseFloat(d.cash || 0) - yesterdayWithdrawalCash;
                    // Table 'O' column represents the full total online balances matching the Settings expected total.
                    startCurBank = parseFloat(d.online || 0) - (yesterdaySubWithdrawals['online_p1'] || 0) - (yesterdaySubWithdrawals['online_p2'] || 0) - (yesterdaySubWithdrawals['online_p3'] || 0) - (yesterdaySubWithdrawals['other'] || 0);
                    startCurRoinet = parseFloat(d.roinet || 0);
                    startCurJio = parseFloat(d.jio || 0);
                    startCurCrgb = parseFloat(d.go2sms || 0); // CRGB saved in go2sms historically
                    startCurPending = parseFloat(d.pending || 0);
                    startOnline = startCurBank + startCurRoinet + startCurCrgb + startCurJio + startCurPending;

                    startOnlineP1 = parseFloat(d.online_p1 || 0) - (yesterdaySubWithdrawals['online_p1'] || 0);
                    startOnlineP2 = parseFloat(d.online_p2 || 0) - (yesterdaySubWithdrawals['online_p2'] || 0);
                    startOnlineP3 = parseFloat(d.online_p3 || 0) - (yesterdaySubWithdrawals['online_p3'] || 0);
                    const totalSplitOnline = startOnlineP1 + startOnlineP2 + startOnlineP3;
                    const onlineOpeningFallback = parseFloat(d.online || 0) - yesterdayWithdrawalsOnline;
                    startOther = totalSplitOnline > 0 ? (onlineOpeningFallback - totalSplitOnline) : onlineOpeningFallback;

                    const opR1 = parseFloat(d.roinet_1 || 0);
                    const opR2 = parseFloat(d.roinet_2 || 0);
                    const opA1 = parseFloat(d.airtel_1 || 0);
                    const opA2 = parseFloat(d.airtel_2 || 0);
                    const opSm = parseFloat(d.spicemoney || 0);
                    const totalSplitCsp = opR1 + opR2 + opA1 + opA2 + opSm;
                    startRoinet1 = totalSplitCsp > 0 ? opR1 : startCurRoinet;
                    startRoinet2 = opR2;
                    startAirtel1 = opA1;
                    startAirtel2 = opA2;
                    startSpice = opSm;

                    const opC1 = parseFloat(d.cgb_1 || d.crgb_1 || 0);
                    const opC2 = parseFloat(d.cgb_2 || d.crgb_2 || 0);
                    const totalSplitC = opC1 + opC2;
                    startCgb1 = totalSplitC > 0 ? opC1 : startCurCrgb;
                    startCgb2 = opC2;
                }

                // Calculate running balances: Sort chronologically (Oldest first)
                txns.sort((a, b) => (a.timestamp?.seconds || 0) - (b.timestamp?.seconds || 0));

                let currentCash = startCash;
                let currentOnline = startOnline;
                let curBank = startCurBank;
                let curRoinet = startCurRoinet;
                let curJio = startCurJio;
                let curCrgb = startCurCrgb;
                let curPending = startCurPending;

                let curOnlineP1 = startOnlineP1;
                let curOnlineP2 = startOnlineP2;
                let curOnlineP3 = startOnlineP3;
                let curOther = startOther;
                let curRoinet1 = startRoinet1;
                let curRoinet2 = startRoinet2;
                let curAirtel1 = startAirtel1;
                let curAirtel2 = startAirtel2;
                let curSpice = startSpice;
                let curCgb1 = startCgb1;
                let curCgb2 = startCgb2;

                txns = txns.map(t => {
                    const prevCash = currentCash;
                    const prevOnline = currentOnline;
                    const prevBank = curBank;
                    const prevRoinet = curRoinet;
                    const prevJio = curJio;
                    const prevCrgb = curCrgb;
                    const prevPending = curPending;

                    const prevOnlineP1 = curOnlineP1;
                    const prevOnlineP2 = curOnlineP2;
                    const prevOnlineP3 = curOnlineP3;
                    const prevOther = curOther;
                    const prevRoinet1 = curRoinet1;
                    const prevRoinet2 = curRoinet2;
                    const prevAirtel1 = curAirtel1;
                    const prevAirtel2 = curAirtel2;
                    const prevSpice = curSpice;
                    const prevCgb1 = curCgb1;
                    const prevCgb2 = curCgb2;

                    const amt = parseFloat(t.amount || 0);
                    const chg = parseFloat(t.charges || 0);
                    const provider = (t.provider || "").trim().toLowerCase();

                    const modifyCgbSub = (providerStr, amount) => {
                        const p = (providerStr || '').toLowerCase().replace(/[\s\-_()]+/g, '');
                        if (p.includes('dalai') || p.includes('cgb2') || p.includes('crgb2')) curCgb2 += amount;
                        else curCgb1 += amount;
                    };
                    const modifyCspSub = (providerStr, amount) => {
                        const p = (providerStr || '').toLowerCase().replace(/[\s\-_]+/g, '');
                        if (p.includes('roinet(parsu)') || p.includes('roinetparsu') || p === 'roinet1') curRoinet1 += amount;
                        else if (p.includes('roinet(dalai)') || p.includes('roinetdalai') || p === 'roinet2') curRoinet2 += amount;
                        else if (p.includes('airtel(parsu)') || p.includes('airtelparsu') || p === 'airtel1') curAirtel1 += amount;
                        else if (p.includes('airtel(dalai)') || p.includes('airteldalai') || p === 'airtel2') curAirtel2 += amount;
                        else if (p.includes('spicemoney') || p.includes('spice')) curSpice += amount;
                        else if (p.includes('airtel')) curAirtel1 += amount;
                        else if (p.includes('roinet')) curRoinet1 += amount;
                    };

                    const addAmt = (providerStr, amount) => {
                        if (providerStr.includes('roinet') || providerStr.includes('airtel') || providerStr.includes('spicemoney')) {
                            curRoinet += amount;
                            modifyCspSub(providerStr, amount);
                        }
                        else if (providerStr.includes('crgb') || providerStr.includes('cgb')) { curCrgb += amount; modifyCgbSub(providerStr, amount); }
                        else if (providerStr.includes('jio')) curJio += amount;
                        else curBank += amount;
                    };

                    const modifyOnlineSub = (dest, val) => {
                        if (dest === 'online_p1') curOnlineP1 += val;
                        else if (dest === 'online_p2') curOnlineP2 += val;
                        else if (dest === 'online_p3') curOnlineP3 += val;
                        else curOther += val;
                    };

                    if (!['CSP_COMMISSION', 'CSP_SUBSCRIPTION'].includes(t.type)) {
                        if (t.chargesType === 'Online') {
                            curBank += chg;
                            const dest = getOnlineDest(t.chargesAccount || t.receivedIn || t.depositBy || provider);
                            modifyOnlineSub(dest, chg);
                        } else {
                            currentCash += chg;
                        }
                    }

                    if (['AEPS', 'MATM', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'ADMIN_WITHDRAWAL'].includes(t.type)) {
                        currentCash -= amt;
                        addAmt(provider, amt);
                        if (!provider.includes('roinet') && !provider.includes('airtel') && !provider.includes('spicemoney') && !provider.includes('crgb') && !provider.includes('jio')) {
                            const dest = getOnlineDest(t.depositBy || t.paymentApp || provider);
                            modifyOnlineSub(dest, amt);
                        }
                    } else if (t.type === 'AADHAAR_PAY') {
                        const provCharge = parseFloat(t.providerCharge || 0);
                        currentCash -= amt;
                        const walletCredit = amt - provCharge;
                        addAmt(provider, walletCredit);
                        if (!provider.includes('roinet') && !provider.includes('airtel') && !provider.includes('spicemoney') && !provider.includes('crgb') && !provider.includes('jio')) {
                            const dest = getOnlineDest(t.depositBy || t.paymentApp || provider);
                            modifyOnlineSub(dest, walletCredit);
                        }
                    } else if (['DEPOSIT', 'AADHAAR_DEPOSIT', 'FREE_DEPOSIT', 'ADMIN_DEPOSIT'].includes(t.type)) {
                        currentCash += amt;
                        addAmt(provider, -amt);
                        if (!provider.includes('roinet') && !provider.includes('airtel') && !provider.includes('spicemoney') && !provider.includes('crgb') && !provider.includes('jio')) {
                            const dest = getOnlineDest(t.depositBy || provider);
                            modifyOnlineSub(dest, -amt);
                        }
                    } else if (['DISHTV_RECHARGE', 'MOBILE_RECHARGE', 'ELECTRICITY_BILL', 'PAN_CARD', 'LOAN_REPAYMENT'].includes(t.type)) {
                        if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                            curRoinet -= amt;
                            modifyCspSub(provider, -amt);
                        } else if (provider.includes('crgb') || provider.includes('cgb')) {
                            curCrgb -= amt;
                            modifyCgbSub(provider, -amt);
                        } else {
                            curBank -= amt;
                            const dest = getOnlineDest(provider.includes('online') ? provider : t.depositBy);
                            modifyOnlineSub(dest, -amt);
                        }
                        if (t.chargesType === 'Online') {
                            curBank += amt;
                            const dest = getOnlineDest(t.chargesAccount || t.depositBy);
                            modifyOnlineSub(dest, amt);
                        } else {
                            currentCash += amt;
                        }
                    } else if (t.type === 'OPEN_ACCOUNT') {
                        if (provider.includes('airtel') || provider.includes('roinet') || provider.includes('spicemoney')) {
                            curRoinet -= amt;
                            modifyCspSub(provider, -amt);
                            if (t.chargesType === 'Online') {
                                curBank += amt;
                                const dest = getOnlineDest(t.chargesAccount || t.depositBy);
                                modifyOnlineSub(dest, amt);
                            } else {
                                currentCash += amt;
                            }
                        } else if (provider.includes('crgb')) {
                            if (amt > 0) {
                                if (t.chargesType === 'Online') {
                                    curBank += amt;
                                    const dest = getOnlineDest(t.chargesAccount || t.depositBy);
                                    modifyOnlineSub(dest, amt);
                                } else {
                                    currentCash += amt;
                                }
                            }
                        }
                    } else if (t.type === 'JIO_RECHARGE') {
                        curJio -= amt; // Jio wallet decreases
                        if (t.provider === 'Online' || provider !== 'cash') {
                            curBank += amt; // Paid via online bank, net zero
                            const dest = getOnlineDest(t.receivedIn || t.depositBy || provider);
                            modifyOnlineSub(dest, amt);
                        } else {
                            currentCash += amt;
                        }
                    } else if (t.type === 'JIO_TOPUP') {
                        curJio += (amt + chg);
                        curBank -= amt;
                        modifyOnlineSub(getOnlineDest(t.depositBy || provider), -amt);
                        if (t.chargesType === 'Online') {
                            curBank -= chg;
                            modifyOnlineSub(getOnlineDest(t.chargesAccount || t.depositBy), -chg);
                        } else {
                            currentCash -= chg;
                        }
                    } else if (['CSP_COMMISSION', 'OTHER_INCOME'].includes(t.type)) {
                        if (t.provider === 'Cash' || provider === 'cash') {
                            currentCash += (amt + chg);
                        } else {
                            if (t.type === 'OTHER_INCOME') {
                                addAmt(provider, amt + chg);
                                if (!provider.includes('roinet') && !provider.includes('airtel') && !provider.includes('spicemoney') && !provider.includes('crgb') && !provider.includes('jio')) {
                                    modifyOnlineSub(getOnlineDest(t.depositBy || provider), amt + chg);
                                }
                            } else {
                                addAmt(provider, chg);
                            }
                        }
                    } else if (t.type === 'CSP_SUBSCRIPTION') {
                        const cspProv = provider;
                        if (cspProv.includes('roinet') || cspProv.includes('airtel') || cspProv.includes('spicemoney')) {
                            curRoinet -= amt;
                            modifyCspSub(cspProv, -amt);
                        } else if (cspProv.includes('crgb') || cspProv.includes('cgb')) {
                            curCrgb -= amt;
                            modifyCgbSub(cspProv, -amt);
                        } else {
                            curBank -= amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), -amt);
                        }
                    } else if (t.type === 'GOLD_SIP') {
                        if (t.depositBy) addAmt(t.depositBy, -amt);
                        else addAmt('shop', -amt);
                        modifyOnlineSub(getOnlineDest(t.depositBy || 'shop'), -amt);
                    } else if (t.type === 'CREDIT_GIVEN') {
                        if (provider === 'cash') currentCash -= amt;
                        else {
                            curBank -= amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), -amt);
                        }
                    } else if (['CREDIT_RECEIVED', 'CUST_MONEY_IN'].includes(t.type)) {
                        if (provider === 'cash') currentCash += amt;
                        else {
                            curBank += amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), amt);
                        }
                    } else if (['CUST_MONEY_OUT', 'DAILY_EXPENSE'].includes(t.type)) {
                        if (provider === 'cash') currentCash -= amt;
                        else {
                            curBank -= amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), -amt);
                        }
                    } else if (t.type === 'DAMAGED_CURRENCY') {
                        currentCash -= amt;
                    } else if (t.type === 'DAMAGED_RECOVERY') {
                        if (provider === 'cash') currentCash += amt;
                        else {
                            curBank += amt;
                            addAmt(provider, amt);
                            if (!provider.includes('roinet') && !provider.includes('airtel') && !provider.includes('spicemoney') && !provider.includes('crgb') && !provider.includes('jio')) {
                                modifyOnlineSub(getOnlineDest(t.depositBy || provider), amt);
                            }
                        }
                    } else if (t.type === 'CASH_WITHDRAWAL') {
                        curBank -= amt;
                        currentCash += amt;
                        modifyOnlineSub(getOnlineDest(t.depositBy || provider), -amt);
                    } else if (t.type === 'CASH_DEPOSIT') {
                        currentCash -= amt;
                        curBank += amt;
                        modifyOnlineSub(getOnlineDest(t.depositBy || provider), amt);
                    } else if (t.type === 'SETTLEMENT') {
                        curBank += amt;
                        modifyOnlineSub(getOnlineDest(t.depositBy || provider), amt);
                        if (t.chargesType === 'Online') {
                            curBank -= chg;
                            modifyOnlineSub(getOnlineDest(t.chargesAccount || t.depositBy || provider), -chg);
                        } else {
                            currentCash -= chg;
                        }
                        
                        const totalDeduction = amt + chg;
                        if (provider.includes('roinet') || provider.includes('airtel') || provider.includes('spicemoney')) {
                            curRoinet -= totalDeduction;
                            modifyCspSub(provider, -totalDeduction);
                        } else if (provider.includes('crgb') || provider.includes('cgb')) {
                            curCrgb -= totalDeduction;
                            modifyCgbSub(provider, -totalDeduction);
                        } else if (provider.includes('jio')) {
                            curJio -= totalDeduction;
                        } else {
                            curBank -= totalDeduction;
                            modifyOnlineSub(getOnlineDest(t.depositBy), -totalDeduction);
                        }
                    } else if (t.type === 'ONLINE_WORK') {
                        curBank -= amt;
                        modifyOnlineSub(getOnlineDest(t.depositBy), -amt);
                        if (provider === 'cash') {
                            currentCash += amt;
                        } else {
                            curBank += amt;
                            modifyOnlineSub(getOnlineDest(t.receivedIn), amt);
                        }
                    } else if (t.type === 'ADD_CAPITAL') {
                        if (provider === 'cash') currentCash += amt;
                        else {
                            curBank += amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), amt);
                        }
                    } else if (t.type === 'SHARE_WITHDRAWN') {
                        if (provider === 'cash') currentCash -= amt;
                        else {
                            curBank -= amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), -amt);
                        }
                    } else if (t.type === 'PENDING_ADD') {
                        curPending += amt;
                        if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) {
                            currentCash -= amt;
                        } else {
                            curBank -= amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), -amt);
                        }
                    } else if (t.type === 'PENDING_REMOVE') {
                        curPending -= amt;
                        if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) {
                            currentCash += amt;
                        } else {
                            curBank += amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), amt);
                        }
                    } else if (t.type === 'EMI_COLLECTION' || t.type === 'INTEREST_INCOME' || t.type === 'PROCESSING_FEE') {
                        if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) {
                            currentCash += amt;
                        } else {
                            curBank += amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), amt);
                        }
                    } else if (t.type === 'EMI_REVERSAL' || t.type === 'EMI_DISBURSEMENT') {
                        if (provider === 'cash' || (t.depositBy && t.depositBy.trim().toLowerCase() === 'cash')) {
                            currentCash -= amt;
                        } else {
                            curBank -= amt;
                            modifyOnlineSub(getOnlineDest(t.depositBy || provider), -amt);
                        }
                    } else if (t.type === 'ONLINE_EXCHANGE') {
                        let sourceDest = getOnlineDest(t.paymentApp || t.depositBy);
                        let targetDest = getOnlineDest(t.provider || t.receivedIn);
                        modifyOnlineSub(sourceDest, -amt);
                        modifyOnlineSub(targetDest, amt);
                    } else if (t.type === 'CSP_WALLET_LOAD') {
                        curBank -= amt;
                        const sourceDest = getOnlineDest(t.paymentApp || t.depositBy);
                        modifyOnlineSub(sourceDest, -amt);

                        const walletProv = (t.provider || '').trim().toLowerCase();
                        if (walletProv.includes('crgb') || walletProv.includes('cgb')) {
                            curCrgb += amt;
                            modifyCgbSub(t.provider || walletProv, amt);
                        } else {
                            curRoinet += amt;
                            modifyCspSub(walletProv, amt);
                        }
                    }
                    
                    // Always perfectly sync currentOnline with its components
                    currentOnline = curBank + curRoinet + curCrgb + curJio + curPending;

                    return {
                        ...t,
                        runningCash: currentCash,
                        runningOnline: currentOnline,
                        cashDiff: currentCash - prevCash,
                        onlineDiff: currentOnline - prevOnline,
                        breakdown: {
                            bank: curBank, diffBank: curBank - prevBank,
                            roinet: curRoinet, diffRoinet: curRoinet - prevRoinet,
                            jio: curJio, diffJio: curJio - prevJio,
                            crgb: curCrgb, diffCrgb: curCrgb - prevCrgb,
                            pending: curPending, diffPending: curPending - prevPending,
                            subAccounts: {
                                online_p1: curOnlineP1,
                                online_p2: curOnlineP2,
                                online_p3: curOnlineP3,
                                other: curOther
                            },
                            subAccountDeltas: {
                                online_p1: curOnlineP1 - prevOnlineP1,
                                online_p2: curOnlineP2 - prevOnlineP2,
                                online_p3: curOnlineP3 - prevOnlineP3,
                                other: curOther - prevOther
                            },
                            cspWallets: {
                                airtel_1: curAirtel1,
                                airtel_2: curAirtel2,
                                roinet_1: curRoinet1,
                                roinet_2: curRoinet2,
                                spicemoney: curSpice
                            },
                            cspWalletDeltas: {
                                airtel_1: curAirtel1 - prevAirtel1,
                                airtel_2: curAirtel2 - prevAirtel2,
                                roinet_1: curRoinet1 - prevRoinet1,
                                roinet_2: curRoinet2 - prevRoinet2,
                                spicemoney: curSpice - prevSpice
                            }
                        },
                        subAccountDeltas: {
                            online_p1: curOnlineP1 - prevOnlineP1,
                            online_p2: curOnlineP2 - prevOnlineP2,
                            online_p3: curOnlineP3 - prevOnlineP3,
                            other: curOther - prevOther,
                            airtel_1: curAirtel1 - prevAirtel1,
                            airtel_2: curAirtel2 - prevAirtel2,
                            roinet_1: curRoinet1 - prevRoinet1,
                            roinet_2: curRoinet2 - prevRoinet2,
                            spicemoney: curSpice - prevSpice,
                            crgb: curCrgb - prevCrgb
                        },
                        subAccountBalances: {
                            online_p1: curOnlineP1,
                            online_p2: curOnlineP2,
                            online_p3: curOnlineP3,
                            other: curOther,
                            airtel_1: curAirtel1,
                            airtel_2: curAirtel2,
                            roinet_1: curRoinet1,
                            roinet_2: curRoinet2,
                            spicemoney: curSpice,
                            crgb: curCrgb
                        }
                    };
                });

                if (!window._onlineBreakdown) window._onlineBreakdown = { opening: {}, closing: {} };
                window._onlineBreakdown.opening = {
                    online_p1: startOnlineP1,
                    online_p2: startOnlineP2,
                    online_p3: startOnlineP3,
                    other: startOther,
                    total: startOnlineP1 + startOnlineP2 + startOnlineP3 + startOther
                };
                window._onlineBreakdown.closing = {
                    online_p1: curOnlineP1,
                    online_p2: curOnlineP2,
                    online_p3: curOnlineP3,
                    other: curOther,
                    total: curOnlineP1 + curOnlineP2 + curOnlineP3 + curOther
                };

                if (!window._roinetBreakdown) window._roinetBreakdown = { opening: {}, closing: {} };
                window._roinetBreakdown.opening = {
                    roinet_1: startRoinet1,
                    roinet_2: startRoinet2,
                    airtel_1: startAirtel1,
                    airtel_2: startAirtel2,
                    spicemoney: startSpice,
                    total: startRoinet1 + startRoinet2 + startAirtel1 + startAirtel2 + startSpice
                };
                window._roinetBreakdown.closing = {
                    roinet_1: curRoinet1,
                    roinet_2: curRoinet2,
                    airtel_1: curAirtel1,
                    airtel_2: curAirtel2,
                    spicemoney: curSpice,
                    total: curRoinet1 + curRoinet2 + curAirtel1 + curAirtel2 + curSpice
                };

                window._cgbBreakdown = {
                    opening: {
                        cgb_1: startCgb1,
                        cgb_2: startCgb2,
                        total: startCurCrgb
                    },
                    closing: {
                        cgb_1: curCgb1,
                        cgb_2: curCgb2,
                        total: curCrgb
                    },
                    lastChange: {
                        cgb_1: window._cgbBreakdown?.lastChange?.cgb_1 ?? (curCgb1 - startCgb1),
                        cgb_2: window._cgbBreakdown?.lastChange?.cgb_2 ?? (curCgb2 - startCgb2),
                        total: window._cgbBreakdown?.lastChange?.total ?? (curCrgb - startCurCrgb),
                        mostRecent: window._cgbBreakdown?.lastChange?.mostRecent ?? null
                    }
                };
                window._crgbBreakdown = window._cgbBreakdown;

                allTxnsForDate = txns;
                window.allTxnsForDate = txns;
                currentSelectedDate = date;
                currentStartCash = startCash;
                currentStartOnline = startOnline;
                if (mySeq !== loadTxnSeq) return;
                lastRenderedCoreSig = coreSig;
                renderBadgesAndTable();

                // Update daily summary badges
                updateDailyBalances(date, txns);
                hasRenderedInitialTxns = true;
                if (typeof window.setTxnCenterLoading === 'function') window.setTxnCenterLoading(false);
            }, (error) => {
                if (typeof window.setTxnCenterLoading === 'function') window.setTxnCenterLoading(false);
                console.error('Daily Transactions Listener Error:', error);
                if (tableBody) {
                    tableBody.innerHTML = `
                        <tr>
                            <td colspan="7" class="px-6 py-10 text-center text-rose-500 font-bold border-2 border-rose-100 rounded-xl bg-rose-50/50">
                                <span class="material-symbols-outlined text-4xl mb-2">error</span>
                                <div class="text-lg">Failed to load transactions</div>
                                <div class="text-xs opacity-70 font-medium mt-1">Error: ${error.message}</div>
                                <div class="mt-4 text-[10px] text-slate-500 font-normal">If you are using a local file, please run 'node server.js' first.</div>
                            </td>
                        </tr>
                    `;
                }
            });
        } catch (e) {
            if (typeof window.setTxnCenterLoading === 'function') window.setTxnCenterLoading(false);
            console.error('Error setting up daily txn listener:', e);
        }
    };

    // Last 10 Rows Filter
    window.showOnlyLast10 = true;
    const toggleLast10Btn = document.getElementById('toggle-last-10-btn');
    const updateLast10BtnDisplay = () => {
        if (!toggleLast10Btn) return;
        if (window.showOnlyLast10) {
            toggleLast10Btn.className = "flex items-center justify-center sm:gap-1.5 w-10 h-10 sm:w-auto sm:h-9 sm:px-3 rounded-md bg-primary text-white hover:bg-primary/90 transition-all border border-primary/20 font-bold text-xs shadow-lg shadow-primary/10 cursor-pointer shrink-0 whitespace-nowrap";
        } else {
            toggleLast10Btn.className = "flex items-center justify-center sm:gap-1.5 w-10 h-10 sm:w-auto sm:h-9 sm:px-3 rounded-md bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 hover:bg-primary/5 hover:text-primary transition-all border border-slate-200 dark:border-white/5 font-bold text-xs cursor-pointer shrink-0 whitespace-nowrap";
        }
    };
    if (toggleLast10Btn) {
        toggleLast10Btn.onclick = () => {
            window.showOnlyLast10 = !window.showOnlyLast10;
            updateLast10BtnDisplay();
            renderBadgesAndTable();
            if (typeof window.applyDailyTxnFilters === 'function') {
                window.applyDailyTxnFilters();
            }
        };
        updateLast10BtnDisplay();
    }

    // Account Filter Functionality (Option A)
    const accFilterBtn = document.getElementById('account-filter-btn');
    const updateAccountFilterBtnDisplay = () => {
        if (!accFilterBtn) return;
        if (currentAccountFilter && currentAccountFilter !== 'ALL') {
            accFilterBtn.className = "flex items-center justify-center gap-1.5 w-full sm:w-auto h-9 px-3 rounded-md bg-blue-50 text-blue-600 dark:bg-blue-500/20 dark:text-blue-300 transition-all border border-blue-500/30 font-bold text-xs shrink-0 cursor-pointer whitespace-nowrap";
        } else {
            accFilterBtn.className = "flex items-center justify-center gap-1.5 w-full sm:w-auto h-9 px-3 rounded-md bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 hover:bg-indigo-50 hover:text-indigo-600 dark:hover:bg-indigo-500/10 dark:hover:text-indigo-400 transition-all border border-slate-200 dark:border-white/5 font-bold text-xs shrink-0 cursor-pointer whitespace-nowrap";
        }
    };

    const accFilterSelect = document.getElementById('account-filter-select');
    if (accFilterSelect) {
        accFilterSelect.value = currentAccountFilter;
        accFilterSelect.onchange = (e) => {
            let val = e.target.value;
            if (val === 'crgb' || val === 'cgb') val = 'cgb_1';
            currentAccountFilter = val;
            window.currentAccountFilter = currentAccountFilter;
            updateAccountFilterBtnDisplay();
            renderBadgesAndTable();
        };
    }
    const accResetBtn = document.getElementById('acc-ledger-reset-btn');
    if (accResetBtn) {
        accResetBtn.onclick = () => {
            currentAccountFilter = 'ALL';
            window.currentAccountFilter = 'ALL';
            if (accFilterSelect) accFilterSelect.value = 'ALL';
            updateAccountFilterBtnDisplay();
            renderBadgesAndTable();
        };
    }
    window.selectAccountFilter = (accKey) => {
        if (accKey === 'crgb' || accKey === 'cgb') accKey = 'cgb_1';
        currentAccountFilter = accKey || 'ALL';
        window.currentAccountFilter = currentAccountFilter;
        const sel = document.getElementById('account-filter-select');
        if (sel) sel.value = currentAccountFilter;
        updateAccountFilterBtnDisplay();
        renderBadgesAndTable();
    };
    updateAccountFilterBtnDisplay();

    // Checking Mode & Search Functionality
    window.isCheckingMode = false;
    const toggleCheckingModeBtn = document.getElementById('toggle-checking-mode-btn');
    const checkingModeControls = document.getElementById('checking-mode-controls');
    const checkingColHeader = document.getElementById('checking-col-header');
    const searchInput = document.getElementById('txn-search-input');
    const checkingFilter = document.getElementById('checking-filter');

    // All-Time Search Functionality
    window.isAllTimeSearchMode = false;
    const toggleAllTimeSearchBtn = document.getElementById('toggle-all-time-search-btn');
    const allTimeSearchBanner = document.getElementById('all-time-search-banner');
    const allTimeSearchCountBadge = document.getElementById('all-time-search-count-badge');
    const summaryBalancesGrid = document.getElementById('summary-balances-grid');
    const summaryBadgesArea = document.getElementById('summary-badges-area');

    // Toggle Summary Visibility Logic
    const toggleSummaryGridBtn = document.getElementById('toggle-summary-visibility-btn');
    if (toggleSummaryGridBtn) {
        let isSummaryVisible = localStorage.getItem('isSummaryVisible') !== 'false'; // default true
        
        const updateSummaryVisibility = () => {
            const icon = toggleSummaryGridBtn.querySelector('.material-symbols-outlined');
            const text = toggleSummaryGridBtn.querySelector('span:not(.material-symbols-outlined)');
            
            const getSetting = window.getAppSetting || ((k, d) => localStorage.getItem(k) !== 'false');
            const adminShowGrid = getSetting('dtxn_showBalancesGrid', true);
            const adminShowBadges = getSetting('dtxn_showSummary', true);

            // Hide the toggle button if admin disabled BOTH
            if (!adminShowGrid && !adminShowBadges) {
                toggleSummaryGridBtn.style.display = 'none';
                if (summaryBalancesGrid) summaryBalancesGrid.style.display = 'none';
                if (summaryBadgesArea) summaryBadgesArea.style.display = 'none';
                return;
            } else {
                toggleSummaryGridBtn.style.display = '';
            }
            
            if (isSummaryVisible) {
                if (summaryBalancesGrid) summaryBalancesGrid.style.display = adminShowGrid ? '' : 'none';
                if (summaryBadgesArea) summaryBadgesArea.style.display = adminShowBadges ? '' : 'none';
                if (icon) icon.innerText = 'visibility_off';
                if (text) text.innerText = 'Hide';
                toggleSummaryGridBtn.classList.remove('bg-amber-50', 'text-amber-600', 'dark:bg-amber-500/10', 'dark:text-amber-400');
                toggleSummaryGridBtn.classList.add('bg-slate-100', 'text-slate-600', 'dark:bg-slate-800', 'dark:text-slate-300', 'hover:bg-amber-50', 'hover:text-amber-600', 'dark:hover:bg-amber-500/10', 'dark:hover:text-amber-400');
            } else {
                if (summaryBalancesGrid) summaryBalancesGrid.style.display = 'none';
                if (summaryBadgesArea) summaryBadgesArea.style.display = 'none';
                if (icon) icon.innerText = 'visibility';
                if (text) text.innerText = 'Show';
                toggleSummaryGridBtn.classList.add('bg-amber-50', 'text-amber-600', 'dark:bg-amber-500/10', 'dark:text-amber-400');
                toggleSummaryGridBtn.classList.remove('bg-slate-100', 'text-slate-600', 'dark:bg-slate-800', 'dark:text-slate-300', 'hover:bg-amber-50', 'hover:text-amber-600', 'dark:hover:bg-amber-500/10', 'dark:hover:text-amber-400');
            }
        };
        
        updateSummaryVisibility(); // initial state
        
        toggleSummaryGridBtn.onclick = () => {
            isSummaryVisible = !isSummaryVisible;
            localStorage.setItem('isSummaryVisible', isSummaryVisible);
            updateSummaryVisibility();
        };

        // Listen for setting changes
        window.addEventListener('appSettingsUpdated', updateSummaryVisibility);
    }
    window.loadMoreDateRangeRows = (step = 300) => {
        if (!Number.isFinite(step)) {
            window._dateRangeRenderLimit = Infinity;
        } else {
            const cur = Number.isFinite(window._dateRangeRenderLimit) ? window._dateRangeRenderLimit : 300;
            window._dateRangeRenderLimit = cur + step;
        }
        renderBadgesAndTable();
    };

    const loadAllTimeTransactions = (fromDate, toDate, customerSearch = '') => {
        try {
            if (unsubscribe) unsubscribe();
            loadTxnSeq++;
            lastRenderedCoreSig = null;
            window._dateRangeRenderLimit = 300;

            const term = customerSearch ? customerSearch.toLowerCase().trim() : '';
            const isAadhaar = term && /^\d{4}$/.test(term);

            let rangeLabel = "";
            if (fromDate && toDate) {
                rangeLabel = `${fromDate} → ${toDate}`;
                if (customerSearch) rangeLabel += ` (${customerSearch})`;
            } else if (customerSearch) {
                rangeLabel = `Search: ${customerSearch}`;
            }

            if (txnDateText) txnDateText.innerText = `Transactions: ${rangeLabel}`;
            if (typeof window.setDateRangeLoadingState === 'function') {
                window.setDateRangeLoadingState(true, rangeLabel);
            }

            if (typeof window.setTxnCenterLoading === 'function') {
                window.setTxnCenterLoading(true, 'Loading Transactions', `Fetching ${rangeLabel}...`);
            }

            if (allTimeSearchCountBadge) allTimeSearchCountBadge.innerText = "Fetching...";
            const dateRangeLabelText = document.getElementById('date-range-label-text');
            if (dateRangeLabelText) dateRangeLabelText.innerText = rangeLabel;

            const txnCollection = collection(db, 'daily_transactions');
            let q;
            
            if (fromDate && toDate) {
                // Normal date range query
                q = query(txnCollection, where('date', '>=', fromDate), where('date', '<=', toDate), orderBy('date', 'desc'));
            } else {
                // Fallback safe query
                q = query(txnCollection, orderBy('date', 'desc'), limit(1000));
            }
            
            unsubscribe = onSnapshot(q, async (snapshot) => {
                let txns = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

                // Fast path: if only Checking Mode checkbox fields (checked/checkedAt) changed, update buttons in place with zero table/card refresh
                const coreSig = buildTxnCoreSig(`DAY:${date}`, txns);
                if (hasRenderedInitialTxns && lastRenderedCoreSig === coreSig) {
                    syncCheckboxStatesOnly(txns);
                    if (typeof window.setTxnCenterLoading === 'function') window.setTxnCenterLoading(false);
                    return;
                }
                
                // Client side filtering for name and partial aadhaar
                if (customerSearch) {
                    const searchLower = customerSearch.toLowerCase().trim().replace(/,/g, '');
                    txns = txns.filter(t => {
                        const nameMatch = (t.customerName || '').toLowerCase().includes(searchLower);
                        const aadhaarMatch = String(t.aadhaarLast4 || '').toLowerCase().includes(searchLower);
                        // Also check extraDetails just in case they put it there
                        const detailsMatch = (t.extraDetails || '').toLowerCase().includes(searchLower);
                        
                        let amountMatch = false;
                        let chargeMatch = false;
                        
                        if (!isNaN(searchLower) && searchLower !== '') {
                            amountMatch = String(t.amount || '') === searchLower;
                            chargeMatch = String(t.providerCharge || t.systemCharge || t.charges || '') === searchLower;
                        } else {
                            amountMatch = String(t.amount || '').toLowerCase().includes(searchLower);
                            chargeMatch = String(t.providerCharge || t.systemCharge || t.charges || '').toLowerCase().includes(searchLower);
                        }
                        
                        const noteMatch = (t.note || '').toLowerCase().includes(searchLower);
                        const remarkMatch = (t.remark || '').toLowerCase().includes(searchLower);
                        
                        return nameMatch || aadhaarMatch || detailsMatch || amountMatch || chargeMatch || noteMatch || remarkMatch;
                    });
                }
                
                txns.sort((a, b) => {
                    const dateA = a.date || "";
                    const dateB = b.date || "";
                    if (dateA !== dateB) return dateB.localeCompare(dateA);
                    return (b.timestamp?.seconds || 0) - (a.timestamp?.seconds || 0);
                });

                const rangeCoreSig = buildTxnCoreSig(`RANGE:${fromDate || ''}:${toDate || ''}:${customerSearch || ''}`, txns);
                if (hasRenderedInitialTxns && lastRenderedCoreSig === rangeCoreSig) {
                    syncCheckboxStatesOnly(txns);
                    if (typeof window.setDateRangeLoadingState === 'function') window.setDateRangeLoadingState(false);
                    if (typeof window.setTxnCenterLoading === 'function') window.setTxnCenterLoading(false);
                    return;
                }

                lastRenderedCoreSig = rangeCoreSig;
                allTxnsForDate = txns;
                window.allTxnsForDate = txns;
                
                if (allTimeSearchCountBadge) {
                    allTimeSearchCountBadge.innerText = `${txns.length} Transactions`;
                }

                // Compute opening + subAccountDeltas/subAccountBalances across the entire range so account filters (CGB BC, Online, Roinet) work accurately!
                const rangeStartDate = fromDate || (txns.length > 0 ? txns[txns.length - 1].date : currentSelectedDate) || currentSelectedDate;
                await updateDailyBalances(rangeStartDate, txns, { skipLowCashCheck: true, isDateRange: true });
                hasRenderedInitialTxns = true;
                if (typeof window.setDateRangeLoadingState === 'function') {
                    window.setDateRangeLoadingState(false);
                }
                if (typeof window.setTxnCenterLoading === 'function') {
                    window.setTxnCenterLoading(false);
                }
            }, (error) => {
                console.error('Date Range Transactions Listener Error:', error);
                if (typeof window.setDateRangeLoadingState === 'function') {
                    window.setDateRangeLoadingState(false);
                }
                if (typeof window.setTxnCenterLoading === 'function') {
                    window.setTxnCenterLoading(false);
                }
                if (allTimeSearchCountBadge) allTimeSearchCountBadge.innerText = 'Error loading';
                if (tableBody) {
                    tableBody.innerHTML = `
                        <tr>
                            <td colspan="7" class="px-6 py-10 text-center text-rose-500 font-bold border-2 border-rose-100 rounded-xl bg-rose-50/50">
                                <span class="material-symbols-outlined text-4xl mb-2">error</span>
                                <div class="text-lg">Failed to load transactions</div>
                                <div class="text-xs opacity-70 font-medium mt-1">Error: ${error.message}</div>
                            </td>
                        </tr>
                    `;
                }
            });
        } catch (e) {
            if (typeof window.setTxnCenterLoading === 'function') window.setTxnCenterLoading(false);
            console.error('Error setting up date range transactions listener:', e);
        }
    };

    const dateRangePanel = document.getElementById('date-range-panel');
    const rangeFromDate = document.getElementById('range-from-date');
    const rangeToDate = document.getElementById('range-to-date');
    const loadDateRangeBtn = document.getElementById('load-date-range-btn');
    const closeDateRangeBtn = document.getElementById('close-date-range-btn');

    // Set default dates: first day of current month -> today (local timezone safe)
    const _today = new Date();
    const _firstOfMonth = new Date(_today.getFullYear(), _today.getMonth(), 1);
    const _fmt = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    if (rangeFromDate) rangeFromDate.value = _fmt(_firstOfMonth);
    if (rangeToDate) rangeToDate.value = _fmt(_today);

    if (toggleAllTimeSearchBtn) {
        toggleAllTimeSearchBtn.onclick = () => {
            window.isAllTimeSearchMode = !window.isAllTimeSearchMode;
            if (window.isAllTimeSearchMode) {
                toggleAllTimeSearchBtn.classList.add('bg-indigo-500', 'text-white', 'border-indigo-500', 'shadow-lg', 'shadow-indigo-500/30');
                toggleAllTimeSearchBtn.classList.remove('bg-slate-100', 'text-slate-600', 'dark:bg-slate-800', 'dark:text-slate-300', 'border-slate-200', 'dark:border-white/5');
                if (dateRangePanel) dateRangePanel.classList.remove('hidden');
                if (summaryBalancesGrid) summaryBalancesGrid.classList.add('hidden');
                if (summaryBadgesArea) summaryBadgesArea.classList.add('hidden');

                // Clear any running checking mode
                document.querySelectorAll('.checking-col-cell').forEach(cell => cell.classList.add('hidden'));
                if (checkingModeControls) checkingModeControls.classList.add('hidden');
                if (toggleCheckingModeBtn) {
                    toggleCheckingModeBtn.classList.remove('bg-emerald-500', 'text-white', 'border-emerald-500', 'shadow-lg', 'shadow-emerald-500/30');
                    toggleCheckingModeBtn.classList.add('bg-slate-100', 'text-slate-600', 'dark:bg-slate-800', 'dark:text-slate-300', 'border-slate-200', 'dark:border-white/5');
                }
                window.isCheckingMode = false;
                if (typeof window.applyTxnDateRangePreset === 'function') {
                    window.applyTxnDateRangePreset('this_month', true);
                }
            } else {
                toggleAllTimeSearchBtn.classList.remove('bg-indigo-500', 'text-white', 'border-indigo-500', 'shadow-lg', 'shadow-indigo-500/30');
                toggleAllTimeSearchBtn.classList.add('bg-slate-100', 'text-slate-600', 'dark:bg-slate-800', 'dark:text-slate-300', 'border-slate-200', 'dark:border-white/5');
                if (dateRangePanel) dateRangePanel.classList.add('hidden');
                if (allTimeSearchBanner) allTimeSearchBanner.classList.add('hidden');

                const getSetting = window.getAppSetting || ((k, d) => localStorage.getItem(k) !== 'false');
                if (getSetting('dtxn_showBalancesGrid', true) && summaryBalancesGrid) {
                    summaryBalancesGrid.classList.remove('hidden');
                }
                if (getSetting('dtxn_showSummary', true) && summaryBadgesArea) {
                    summaryBadgesArea.classList.remove('hidden');
                }

                loadTransactions(currentSelectedDate);
            }
        };
    }

    if (loadDateRangeBtn) {
        loadDateRangeBtn.onclick = () => {
            const from = rangeFromDate ? rangeFromDate.value : '';
            const to = rangeToDate ? rangeToDate.value : '';
            const rangeCustomerSearch = document.getElementById('range-customer-search');
            const customerSearch = rangeCustomerSearch ? rangeCustomerSearch.value : '';
            
            const term = customerSearch.trim();
            const isAadhaar = term && /^\d{4}$/.test(term);

            if (!from || !to) {
                if (typeof Swal !== 'undefined') {
                    Swal.fire({ title: 'Select Dates', text: 'Please select both From and To dates.', icon: 'warning', confirmButtonColor: '#7f13ec' });
                } else {
                    alert('Please select both From and To dates.');
                }
                return;
            } else if (from > to) {
                if (typeof Swal !== 'undefined') {
                    Swal.fire({ title: 'Invalid Range', text: 'From date cannot be after To date.', icon: 'error', confirmButtonColor: '#7f13ec' });
                } else {
                    alert('From date cannot be after To date.');
                }
                return;
            }
            
            if (allTimeSearchBanner) allTimeSearchBanner.classList.remove('hidden');
            if (typeof window.setDateRangeLoadingState === 'function') {
                window.setDateRangeLoadingState(true, `${from} → ${to}`);
            }
            loadAllTimeTransactions(from, to, customerSearch);
        };
    }

    if (closeDateRangeBtn) {
        closeDateRangeBtn.onclick = () => {
            window.isAllTimeSearchMode = false;
            toggleAllTimeSearchBtn.classList.remove('bg-indigo-500', 'text-white', 'border-indigo-500', 'shadow-lg', 'shadow-indigo-500/30');
            toggleAllTimeSearchBtn.classList.add('bg-slate-100', 'text-slate-600', 'dark:bg-slate-800', 'dark:text-slate-300', 'border-slate-200', 'dark:border-white/5');
            if (dateRangePanel) dateRangePanel.classList.add('hidden');
            if (allTimeSearchBanner) allTimeSearchBanner.classList.add('hidden');
            const getSetting = window.getAppSetting || ((k, d) => localStorage.getItem(k) !== 'false');
            if (getSetting('dtxn_showBalancesGrid', true) && summaryBalancesGrid) summaryBalancesGrid.classList.remove('hidden');
            if (getSetting('dtxn_showSummary', true) && summaryBadgesArea) summaryBadgesArea.classList.remove('hidden');
            loadTransactions(currentSelectedDate);
        };
    }

    window.applyDailyTxnFilters = () => {
        if (!tableBody) return;
        const term = searchInput ? searchInput.value.toLowerCase().trim().replace(/,/g, '') : '';
        const keywords = term.split(/\s+/).filter(k => k.length > 0);
        const filterVal = checkingFilter ? checkingFilter.value : 'all'; // all, checked, pending
        
        // Use the rows excluding the Opening Balance row (which doesn't have .hover\:bg-primary\\/5 group)
        const rows = Array.from(tableBody.querySelectorAll('tr.group'));
        
        let visibleRowsCount = 0;
        let checkedCount = 0;
        let pendingCount = 0;

        rows.forEach(row => {
            // Remove commas from textContent so searching "1000" matches "1,000.00"
            const text = row.textContent.toLowerCase().replace(/,/g, '');
            const matchesSearch = keywords.every(keyword => {
                if (!isNaN(keyword) && keyword !== '') {
                    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    // Exclude matches preceded by :, -, or # to avoid time, date, and serial numbers.
                    const regex = new RegExp(`(^|[^0-9:#-])${escaped}([^0-9:]|$)`);
                    return regex.test(text);
                }
                return text.includes(keyword);
            });
            
            const btn = row.querySelector('.check-toggle-btn');
            const isChecked = btn ? btn.dataset.checked === 'true' : false;
            
            let matchesChecking = true;
            if (window.isCheckingMode) {
                if (filterVal === 'checked' && !isChecked) matchesChecking = false;
                if (filterVal === 'pending' && isChecked) matchesChecking = false;
            }

            const isVisible = (matchesSearch || keywords.length === 0) && matchesChecking;

            // Always count the row if it matches the text search, regardless of checking-filter state
            if (matchesSearch || keywords.length === 0) {
                if (isChecked) checkedCount++; else pendingCount++;
            }

            if (isVisible) {
                row.style.display = '';
                const serialCell = row.querySelector('.serial-cell');
                if (serialCell && serialCell.dataset.excluded === 'false') {
                    visibleRowsCount++;
                }
            } else {
                row.style.display = 'none';
            }
        });

        // Update counts
        const checkingTotal = checkedCount + pendingCount;
        const checkedEl = document.getElementById('checking-checked-count');
        const pendingEl = document.getElementById('checking-pending-count');
        const totalEl = document.getElementById('checking-total-count');
        
        if (checkedEl) checkedEl.innerText = checkedCount;
        if (pendingEl) pendingEl.innerText = pendingCount;
        if (totalEl) totalEl.innerText = checkingTotal;

        // Update serials dynamically
        let currentSerial = visibleRowsCount;
        rows.forEach(row => {
            if (row.style.display !== 'none') {
                const serialCell = row.querySelector('.serial-cell');
                if (serialCell && serialCell.dataset.excluded === 'false') {
                    const serialText = serialCell.querySelector('.serial-text');
                    if (serialText) {
                        if (keywords.length === 0 && filterVal === 'all') {
                            serialText.innerHTML = '#' + serialCell.dataset.original;
                        } else {
                            serialText.innerHTML = '#' + currentSerial;
                            currentSerial--;
                        }
                    }
                }
            }
        });

        // Update filter tfoot with visible rows total (for search filter)
        const filterTfoot = document.getElementById('txn-filter-tfoot');
        const filterTotalLabel = document.getElementById('filter-total-label');
        const filterTotalCount = document.getElementById('filter-total-count');
        const filterTotalAmount = document.getElementById('filter-total-amount');
        const filterTotalCharges = document.getElementById('filter-total-charges');

        const isSearchActive = keywords.length > 0;
        if (filterTfoot && isSearchActive) {
            // Calculate total from visible rows using data-id to look up allTxnsForDate
            let searchTotal = 0;
            let searchCharges = 0;
            let searchRowCount = 0;
            rows.forEach(row => {
                if (row.style.display !== 'none') {
                    const txnId = row.dataset.id;
                    const txn = (window.allTxnsForDate || []).find(t => t.id === txnId);
                    if (txn) {
                        searchTotal += parseFloat(txn.amount || 0);
                        searchCharges += parseFloat(txn.charges || 0);
                        searchRowCount++;
                    }
                }
            });
            if (filterTotalLabel) filterTotalLabel.textContent = 'Search Total';
            if (filterTotalCount) filterTotalCount.textContent = searchRowCount + ' rows';
            if (filterTotalAmount) filterTotalAmount.textContent = '₹' + searchTotal.toLocaleString('en-IN', { maximumFractionDigits: 0 });
            if (filterTotalCharges) filterTotalCharges.textContent = 'F: ₹' + searchCharges.toLocaleString('en-IN', { maximumFractionDigits: 0 });
            filterTfoot.classList.remove('hidden');
        } else if (filterTfoot && !isSearchActive) {
            // If no search and no type filter, hide the tfoot
            // (type filter tfoot is managed by renderBadgesAndTable)
            const currentFilter = window.currentTxnFilter || 'ALL';
            if (currentFilter === 'ALL') {
                filterTfoot.classList.add('hidden');
            }
        }
    };

    if (searchInput) {
        searchInput.addEventListener('input', () => {
            if (window.isAllTimeSearchMode) {
                renderBadgesAndTable();
            } else {
                window.applyDailyTxnFilters();
            }
        });
    }
    
    if (checkingFilter) {
        checkingFilter.addEventListener('change', window.applyDailyTxnFilters);
    }

    if (toggleCheckingModeBtn) {
        toggleCheckingModeBtn.onclick = () => {
            window.isCheckingMode = !window.isCheckingMode;
            
            if (window.isCheckingMode) {
                toggleCheckingModeBtn.classList.add('bg-emerald-500', 'text-white', 'border-emerald-500', 'shadow-lg', 'shadow-emerald-500/30');
                toggleCheckingModeBtn.classList.remove('bg-slate-100', 'text-slate-600', 'dark:bg-slate-800', 'dark:text-slate-300', 'border-slate-200', 'dark:border-white/5');
                if (checkingModeControls) checkingModeControls.classList.remove('hidden');
                if (checkingModeControls) checkingModeControls.classList.add('flex');
                if (checkingColHeader) checkingColHeader.classList.remove('hidden');
                
                document.querySelectorAll('.checking-col-cell').forEach(cell => cell.classList.remove('hidden'));
                
                // Add green background to checked rows
                document.querySelectorAll('.check-toggle-btn').forEach(btn => {
                    if (btn.dataset.checked === 'true') {
                        const tr = btn.closest('tr');
                        if (tr) {
                            tr.classList.add('bg-emerald-50/50', 'dark:bg-emerald-500/5', 'border-l-2', 'border-emerald-500');
                        }
                    }
                });
            } else {
                toggleCheckingModeBtn.classList.remove('bg-emerald-500', 'text-white', 'border-emerald-500', 'shadow-lg', 'shadow-emerald-500/30');
                toggleCheckingModeBtn.classList.add('bg-slate-100', 'text-slate-600', 'dark:bg-slate-800', 'dark:text-slate-300', 'border-slate-200', 'dark:border-white/5');
                if (checkingModeControls) checkingModeControls.classList.add('hidden');
                if (checkingModeControls) checkingModeControls.classList.remove('flex');
                if (checkingColHeader) checkingColHeader.classList.add('hidden');
                
                document.querySelectorAll('.checking-col-cell').forEach(cell => cell.classList.add('hidden'));
                
                // Reset row backgrounds
                document.querySelectorAll('tr.group').forEach(tr => {
                    tr.classList.remove('bg-emerald-50/50', 'dark:bg-emerald-500/5', 'border-l-2', 'border-emerald-500');
                });
            }
            window.applyDailyTxnFilters();
        };
    }
    
    // Bulk Actions
    const markAllBtn = document.getElementById('checking-mark-all-btn');
    const uncheckAllBtn = document.getElementById('checking-uncheck-all-btn');
    
    if (markAllBtn) {
        markAllBtn.onclick = async () => {
            const result = await window.Swal.fire({
                title: 'Mark all visible rows?',
                text: 'All currently visible rows will be marked as checked.',
                icon: 'question',
                showCancelButton: true,
                confirmButtonColor: '#10b981',
                cancelButtonColor: '#64748b',
                confirmButtonText: 'Yes, mark all'
            });
            if (!result.isConfirmed) return;
            const rows = Array.from(tableBody.querySelectorAll('tr.group')).filter(r => r.style.display !== 'none');
            const targetBtns = rows.map(r => r.querySelector('.check-toggle-btn')).filter(b => b && b.dataset.checked !== 'true');
            if (targetBtns.length === 0) return;

            const nowIso = new Date().toISOString();
            targetBtns.forEach(btn => window._setCheckBtnState?.(btn, true, nowIso, true));
            if (typeof window.applyDailyTxnFilters === 'function') window.applyDailyTxnFilters();

            markAllBtn.innerHTML = '<div class="size-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></div> Updating...';
            try {
                for (let i = 0; i < targetBtns.length; i += 400) {
                    const batch = writeBatch(db);
                    targetBtns.slice(i, i + 400).forEach(btn => {
                        batch.update(doc(db, 'daily_transactions', btn.dataset.id), { checked: true, checkedAt: nowIso });
                    });
                    await batch.commit();
                }
            } catch (err) {
                console.error('Mark All failed:', err);
            }
            markAllBtn.innerHTML = '<span class="material-symbols-outlined text-[14px]">done_all</span> Mark All';
        };
    }
    
    if (uncheckAllBtn) {
        uncheckAllBtn.onclick = async () => {
            const result = await window.Swal.fire({
                title: 'Uncheck all visible rows?',
                text: 'All currently visible rows will be unmarked.',
                icon: 'question',
                showCancelButton: true,
                confirmButtonColor: '#f59e0b',
                cancelButtonColor: '#64748b',
                confirmButtonText: 'Yes, uncheck all'
            });
            if (!result.isConfirmed) return;
            const rows = Array.from(tableBody.querySelectorAll('tr.group')).filter(r => r.style.display !== 'none');
            const targetBtns = rows.map(r => r.querySelector('.check-toggle-btn')).filter(b => b && b.dataset.checked === 'true');
            if (targetBtns.length === 0) return;

            targetBtns.forEach(btn => window._setCheckBtnState?.(btn, false, null, true));
            if (typeof window.applyDailyTxnFilters === 'function') window.applyDailyTxnFilters();

            uncheckAllBtn.innerHTML = '<div class="size-4 border-2 border-rose-600/30 border-t-rose-600 rounded-full animate-spin"></div> Updating...';
            try {
                for (let i = 0; i < targetBtns.length; i += 400) {
                    const batch = writeBatch(db);
                    targetBtns.slice(i, i + 400).forEach(btn => {
                        batch.update(doc(db, 'daily_transactions', btn.dataset.id), { checked: false, checkedAt: null });
                    });
                    await batch.commit();
                }
            } catch (err) {
                console.error('Uncheck All failed:', err);
            }
            uncheckAllBtn.innerHTML = '<span class="material-symbols-outlined text-[14px]">remove_done</span> Uncheck';
        };
    }

    // ==========================================
    // Unified Daily Txn PDF & Excel Export
    // ==========================================
    const downloadPdfBtn = document.getElementById('download-pdf-btn');
    const downloadExcelBtn = document.getElementById('download-excel-btn');

    const getShortBankNameHelper = (name) => {
        if (!name) return '';
        const n = name.toUpperCase().trim();
        const map = {
            'CHHATTISGARH GRAMEEN BANK': 'CGB',
            'CHHATTISGARH RAJYA GRAMIN BANK': 'CGB',
            'CHHATTISGARH GRAMIN BANK': 'CGB',
            'CRGB': 'CGB',
            'CGB': 'CGB',
            'STATE BANK OF INDIA': 'SBI',
            'INDIA POST PAYMENT BANK': 'IPPB',
            'BANK OF BARODA': 'BOB',
            'UCO BANK': 'UCO',
            'UNION BANK': 'UBI',
            'AIRTEL BANK': 'AIRTEL',
            'FINO BANK': 'FINO',
            'INDIAN BANK': 'INDIAN',
            'JILLA SAKAHARI BANK': 'JSB',
            'PUNJAB NATIONAL BANK': 'PNB',
            'HDFC BANK': 'HDFC',
            'ICICI BANK': 'ICICI',
            'AXIS BANK': 'AXIS',
            'CANARA BANK': 'CANARA',
            'BANK OF INDIA': 'BOI',
            'CENTRAL BANK OF INDIA': 'CBI',
            'IDBI BANK': 'IDBI',
            'KOTAK MAHINDRA BANK': 'KOTAK',
            'PAYTM PAYMENTS BANK': 'PAYTM'
        };
        return map[n] || name;
    };

    const CUSTOMER_BANK_EXPORT_TYPES = ['AEPS', 'MATM', 'DEPOSIT', 'AADHAAR_DEPOSIT', 'WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'AADHAAR_PAY'];

    const parseBankUrnHelper = (txn) => {
        if (!txn.bankName) return { accName: '', accNumber: '', bankDisplay: '', typeDisplay: '' };
        // For customer banking txns (AEPS/Deposit/Withdrawal), bankName is the Customer's Bank — never substitute the shopkeeper's own bank account!
        if (CUSTOMER_BANK_EXPORT_TYPES.includes(txn.type)) {
            return { accName: '', accNumber: '', bankDisplay: String(txn.bankName || ''), typeDisplay: '' };
        }
        let holder = '';
        let bank = '';
        let type = '';
        let number = '';

        if (txn.accountId && window.cachedBankAccountsMap && window.cachedBankAccountsMap.has(String(txn.accountId))) {
            const acc = window.cachedBankAccountsMap.get(String(txn.accountId));
            if (acc && acc.name && acc.name.includes('|')) {
                const p = acc.name.split('|');
                holder = p[0] || '';
                bank = p[1] || '';
                number = p[2] || '';
                type = p[3] || 'CURRENT';
            }
        }
        if (!bank && window.cachedBankAccountsMap) {
            for (let acc of window.cachedBankAccountsMap.values()) {
                if (acc.name && acc.name.includes('|')) {
                    const p = acc.name.split('|');
                    const h = p[0] || '';
                    const t = p[3] || 'CURRENT';
                    const n = p[2] || '';
                    const dashMatch = `${h.toUpperCase()} — ${t.toUpperCase()} — ${n}`;
                    const mojibakeMatch = `${h.toUpperCase()} â€” ${t.toUpperCase()} â€” ${n}`;
                    if (txn.bankName === acc.name || txn.bankName === dashMatch || txn.bankName === mojibakeMatch) {
                        holder = h;
                        bank = p[1] || '';
                        number = n;
                        type = t;
                        break;
                    }
                }
            }
        }
        if (!bank) {
            bank = String(txn.bankName || '');
        }
        return { accName: holder, accNumber: number, bankDisplay: bank, typeDisplay: type };
    };

    const formatProviderBankHelper = (txn) => {
        const { bankDisplay, typeDisplay } = parseBankUrnHelper(txn);
        let infoList = [];
        if (bankDisplay) infoList.push(getShortBankNameHelper(bankDisplay) + (typeDisplay ? ' ' + typeDisplay : ''));
        if (txn.paymentApp) infoList.push(txn.paymentApp);
        if (txn.provider && txn.type !== 'SETTLEMENT') {
            if (!infoList.includes(txn.provider)) infoList.push(txn.provider);
        }
        if (txn.depositBy) {
            let prefix = '';
            if (['WITHDRAWAL', 'QR_WITHDRAWAL', 'FREE_WITHDRAWAL', 'SETTLEMENT', 'CUST_MONEY_IN', 'CREDIT_RECEIVED', 'ADD_CAPITAL', 'PENDING_REMOVE', 'DAMAGED_RECOVERY', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE'].includes(txn.type)) prefix = 'Recv: ';
            else if (['CUST_MONEY_OUT', 'CREDIT_GIVEN', 'SHARE_WITHDRAWN', 'JIO_TOPUP', 'DAILY_EXPENSE', 'CASH_WITHDRAWAL', 'PENDING_ADD', 'EMI_REVERSAL', 'EMI_DISBURSEMENT'].includes(txn.type)) prefix = 'Debit: ';
            else if (txn.type === 'CASH_DEPOSIT') prefix = 'Credit: ';
            else if (txn.type === 'ONLINE_WORK') prefix = 'Debit: ';
            else prefix = 'Dep: ';
            infoList.push(prefix + txn.depositBy);
        }
        if (txn.receivedIn) {
            let rPrefix = 'Recv: ';
            if (!infoList.includes(rPrefix + txn.receivedIn)) {
                infoList.push(rPrefix + txn.receivedIn);
            }
        }
        if (['OTHER_INCOME', 'CSP_COMMISSION', 'PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(txn.type)) {
            if ((['OTHER_INCOME', 'PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(txn.type) && txn.chargesType === 'Online' && txn.chargesAccount) || (txn.type === 'CSP_COMMISSION' && txn.provider && txn.provider !== 'Cash')) {
                let acc = txn.type === 'CSP_COMMISSION' ? txn.provider : txn.chargesAccount;
                infoList = ['Online', acc];
            } else {
                infoList = ['Cash'];
            }
        } else if (txn.type === 'GOLD_SIP') {
            infoList = ['Phonepe', txn.depositBy || 'Online(shop)'];
        } else if (txn.type === 'CSP_WALLET_LOAD') {
            infoList = ['Debit: ' + (txn.paymentApp || txn.depositBy || 'Online'), 'Credit: ' + (txn.provider || 'Wallet')];
        }

        const formatB = (str) => {
            if (!str || String(str) === 'NA') return 'NA';
            const s = String(str).trim();
            const upper = s.toUpperCase();

            if (/^(cgb|crgb)(\s+(current|savings|saving))?$/i.test(s)) {
                return s.replace(/^crgb/i, 'CGB').replace(/^cgb/i, 'CGB');
            }

            const shortBanks = ['SBI', 'BOB', 'PNB', 'IPPB', 'UCO', 'UBI', 'AIRTEL', 'FINO', 'INDIAN', 'JSB', 'CANARA', 'BOI', 'CBI', 'IDBI', 'KOTAK', 'PAYTM', 'HDFC', 'ICICI', 'AXIS'];
            const firstWord = upper.split(/[\s|:]+/)[0];
            if (shortBanks.includes(firstWord)) {
                return s;
            }

            if (/cgb/i.test(s) || /crgb/i.test(s)) {
                if (/dalai/i.test(s) || /cgb_2/i.test(s) || /crgb_2/i.test(s)) return 'CGB BC (Dalai)';
                return 'CGB BC (Parsu)';
            }

            return s.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
        };
        let b1 = formatB(infoList[0] || 'NA');
        let b2 = formatB(infoList.length > 1 ? infoList.slice(1).join(' | ') : 'NA');
        return { line1: b1, line2: b2, display: b2 !== 'NA' ? (b1 + '\n' + b2) : b1 };
    };

    const formatDetailsHelper = (txn) => {
        const { accName, accNumber, bankDisplay } = parseBankUrnHelper(txn);
        let d1 = 'NA';
        let d2Arr = [];
        if (txn.type === 'SETTLEMENT') {
            d1 = (txn.provider || 'Wallet') + ' -> ' + (getShortBankNameHelper(bankDisplay) || txn.bankName || 'Bank');
            if (accName) d2Arr.push(accName);
            if (accNumber) d2Arr.push(accNumber);
            if (txn.remark) d2Arr.push(txn.remark);
        } else if (txn.type === 'CSP_WALLET_LOAD') {
            d1 = (txn.paymentApp || txn.depositBy || 'Online') + ' -> ' + (txn.provider || 'Wallet');
            if (txn.remark) d2Arr.push(txn.remark);
        } else if (['CSP_COMMISSION'].includes(txn.type)) {
            d1 = txn.provider || 'CSP Wallet';
            d2Arr.push(txn.remark || 'CSP Commission');
        } else if (!CUSTOMER_BANK_EXPORT_TYPES.includes(txn.type) && accName) {
            d1 = accName;
            if (accNumber) d2Arr.push(accNumber);
            if (txn.extraDetails) d2Arr.push(txn.extraDetails);
            if (txn.address) d2Arr.push(txn.address);
        } else if (txn.type === 'EMI_DISBURSEMENT') {
            if (txn.customerName) {
                d1 = `${txn.customerName}${txn.emiAccountCode ? ` (${txn.emiAccountCode})` : ''}`;
                if (txn.dealerName) d2Arr.push(`Dealer: ${txn.dealerName}`);
                if (txn.remark) d2Arr.push(txn.remark);
            } else {
                d1 = txn.note || 'Shop Payout';
                if (txn.remark) d2Arr.push(txn.remark);
            }
            if (txn.extraDetails) d2Arr.push(txn.extraDetails);
        } else if (txn.type === 'LOAN_REPAYMENT') {
            d1 = txn.note || txn.customerName || txn.remark || 'No Details';
            if (txn.loanCompany) d2Arr.push('Co: ' + txn.loanCompany);
            if (txn.address) d2Arr.push(txn.address);
            if (txn.remark && txn.remark !== d1) d2Arr.push(txn.remark);
        } else if (['CREDIT_GIVEN', 'CREDIT_RECEIVED', 'DAILY_EXPENSE', 'EMI_COLLECTION', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_REVERSAL'].includes(txn.type)) {
            d1 = txn.note || txn.customerName || (txn.type === 'DAILY_EXPENSE' ? 'Daily Expense' : 'No Name');
            if (txn.remark) d2Arr.push(txn.remark);
            if (txn.extraDetails) d2Arr.push(txn.extraDetails);
        } else {
            d1 = txn.remark || txn.note || txn.customerName || (txn.pages ? (txn.type === 'PHOTOCOPY' ? 'Photocopy' : (txn.type === 'PRINTOUT' ? 'Printout' : (txn.type === 'PASSPORT' ? 'Passport Photos' : 'Lamination'))) : (txn.type === 'QR_WITHDRAWAL' ? 'QR Withdrawal' : 'No Details'));
            if (txn.pages) d2Arr.push(txn.type === 'LAMINATION' && txn.laminationSize ? txn.laminationSize + ' (' + txn.pages + ')' : txn.pages + ' ' + (txn.type === 'PASSPORT' ? (txn.pages === 1 ? 'Piece' : 'Pieces') : (txn.type === 'LAMINATION' ? (txn.pages === 1 ? 'Item' : 'Items') : (txn.pages === 1 ? 'Page' : 'Pages'))));
            if (CUSTOMER_BANK_EXPORT_TYPES.includes(txn.type) && bankDisplay) d2Arr.push('Bank: ' + getShortBankNameHelper(bankDisplay));
            if (txn.extraDetails) d2Arr.push(txn.extraDetails);
            if (txn.address) d2Arr.push(txn.address);
        }
        const formatD = (str) => (!str || str === 'NA') ? 'NA' : String(str).replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
        const d1Formatted = formatD(d1);
        const d2Formatted = d2Arr.length > 0 ? formatD(d2Arr.join(' | ')) : 'NA';
        return { line1: d1Formatted, line2: d2Formatted, display: d2Formatted !== 'NA' ? (d1Formatted + '\n' + d2Formatted) : d1Formatted };
    };

    const formatAmountHelper = (txn, isAccExp, filterKey) => {
        const isAmtNA = ['CSP_COMMISSION', 'PHOTOCOPY', 'PRINTOUT', 'PASSPORT', 'LAMINATION'].includes(txn.type);
        const amt = isAmtNA ? null : parseFloat(txn.amount || 0);
        const rem = txn.remainingAmount ? parseFloat(txn.remainingAmount) : null;

        if (isAccExp) {
            const delta = (txn.subAccountDeltas && txn.subAccountDeltas[filterKey]) || 0;
            const subParts = [];
            if (amt !== null && amt > 0) subParts.push('T: Rs. ' + amt.toLocaleString('en-IN'));
            if (rem !== null && rem > 0) subParts.push('R: Rs. ' + rem.toLocaleString('en-IN'));
            const line2 = subParts.length > 0 ? ('\n' + subParts.join(' | ')) : '';
            if (delta > 0) {
                return {
                    pdfDisplay: '+Rs. ' + delta.toLocaleString('en-IN', { minimumFractionDigits: 2 }) + ' (Cr)' + line2,
                    excelDebit: null,
                    excelCredit: delta,
                    excelAmount: amt,
                    excelRemaining: rem,
                    display: '+Rs. ' + delta.toLocaleString('en-IN', { minimumFractionDigits: 2 })
                };
            } else if (delta < 0) {
                return {
                    pdfDisplay: '-Rs. ' + Math.abs(delta).toLocaleString('en-IN', { minimumFractionDigits: 2 }) + ' (Dr)' + line2,
                    excelDebit: Math.abs(delta),
                    excelCredit: null,
                    excelAmount: amt,
                    excelRemaining: rem,
                    display: '-Rs. ' + Math.abs(delta).toLocaleString('en-IN', { minimumFractionDigits: 2 })
                };
            } else {
                return {
                    pdfDisplay: 'Rs. 0.00 (No Chg)' + line2,
                    excelDebit: null,
                    excelCredit: null,
                    excelAmount: amt,
                    excelRemaining: rem,
                    display: 'Rs. 0.00'
                };
            }
        } else {
            if (isAmtNA) {
                return {
                    pdfDisplay: 'NA',
                    excelAmount: null,
                    excelRemaining: null,
                    display: 'NA'
                };
            }
            let pdf = 'Rs. ' + amt.toLocaleString('en-IN', { minimumFractionDigits: 2 });
            if (rem) pdf += '\nRem: Rs. ' + rem.toLocaleString('en-IN');
            return {
                pdfDisplay: pdf,
                excelAmount: amt,
                excelRemaining: rem,
                display: 'Rs. ' + amt.toLocaleString('en-IN', { minimumFractionDigits: 2 })
            };
        }
    };

    const formatChargesHelper = (txn) => {
        if (txn.type === 'MOBILE_RECHARGE') {
            const chgMode = (txn.chargesType === 'Online' && (txn.chargesAccount || txn.depositBy) ? (txn.chargesAccount || txn.depositBy) : (txn.chargesType || 'Cash'));
            return {
                pdfDisplay: '0.00 / ' + chgMode,
                excelCharges: 0,
                excelMode: chgMode,
                display: '0.00'
            };
        }

        const isNA = (['PENDING_ADD', 'PENDING_REMOVE'].includes(txn.type)) || 
            ((['GOLD_SIP', 'FREE_DEPOSIT', 'FREE_WITHDRAWAL', 'ADMIN_DEPOSIT', 'ADMIN_WITHDRAWAL', 'DAMAGED_CURRENCY', 'DAMAGED_RECOVERY', 'CREDIT_GIVEN', 'CREDIT_RECEIVED', 'CUST_MONEY_IN', 'CUST_MONEY_OUT', 'DAILY_EXPENSE', 'JIO_RECHARGE', 'DISH_TV', 'JIO_TOPUP', 'SETTLEMENT', 'CSP_COMMISSION', 'OTHER_INCOME', 'INTEREST_INCOME', 'PROCESSING_FEE', 'EMI_COLLECTION', 'EMI_DISBURSEMENT', 'EMI_REVERSAL', 'ADD_CAPITAL', 'SHARE_WITHDRAWN', 'CASH_WITHDRAWAL', 'CASH_DEPOSIT'].includes(txn.type)) && parseFloat(txn.charges || 0) === 0);
        
        if (isNA || parseFloat(txn.charges || 0) === 0) {
            return {
                pdfDisplay: 'NA',
                excelCharges: 0,
                excelMode: 'NA',
                display: 'NA'
            };
        }

        const chgVal = parseFloat(txn.charges || 0);
        const chgMode = (['SETTLEMENT', 'CSP_COMMISSION'].includes(txn.type)) ? 'Wallet' : 
                        (txn.chargesType === 'Online' && (txn.chargesAccount || txn.depositBy) ? (txn.chargesAccount || txn.depositBy) : (txn.chargesType || 'Cash'));
        
        return {
            pdfDisplay: 'Rs. ' + chgVal.toLocaleString('en-IN', { minimumFractionDigits: 2 }) + '\n(' + chgMode + ')',
            excelCharges: chgVal,
            excelMode: chgMode,
            display: 'Rs. ' + chgVal.toLocaleString('en-IN', { minimumFractionDigits: 2 }) + ' (' + chgMode + ')'
        };
    };

    const formatBalanceHelper = (txn, isAccExp, filterKey) => {
        if (isAccExp) {
            const delta = (txn.subAccountDeltas && txn.subAccountDeltas[filterKey]) || 0;
            const accBal = (txn.subAccountBalances && txn.subAccountBalances[filterKey]) !== undefined ? txn.subAccountBalances[filterKey] : 0;
            const diffStr = delta !== 0 ? (' (' + (delta > 0 ? '+' : '') + delta.toLocaleString('en-IN') + ')') : '';
            return {
                pdfDisplay: 'Bal: Rs. ' + accBal.toLocaleString('en-IN') + diffStr,
                excelBal: accBal,
                excelDiff: delta,
                display: 'Bal: Rs. ' + accBal.toLocaleString('en-IN') + diffStr
            };
        } else {
            const cBal = txn.runningCash !== undefined ? txn.runningCash : 0;
            const cDiff = (txn.cashDiff !== undefined && txn.cashDiff !== 0) ? (' (' + (txn.cashDiff > 0 ? '+' : '') + txn.cashDiff.toLocaleString('en-IN') + ')') : '';
            
            const oBal = txn.runningOnline !== undefined ? txn.runningOnline : 0;
            const oDiff = (txn.onlineDiff !== undefined && txn.onlineDiff !== 0) ? (' (' + (txn.onlineDiff > 0 ? '+' : '') + txn.onlineDiff.toLocaleString('en-IN') + ')') : '';

            return {
                pdfDisplay: 'C: Rs. ' + cBal.toLocaleString('en-IN') + cDiff + '\nO: Rs. ' + oBal.toLocaleString('en-IN') + oDiff,
                excelCashBal: cBal,
                excelCashDiff: txn.cashDiff || 0,
                excelOnlineBal: oBal,
                excelOnlineDiff: txn.onlineDiff || 0,
                display: 'C: Rs. ' + cBal.toLocaleString('en-IN') + cDiff + ' | O: Rs. ' + oBal.toLocaleString('en-IN') + oDiff
            };
        }
    };

    const getExportData = () => {
        const tableBody = document.getElementById('daily-txn-table-body');
        const rows = tableBody ? Array.from(tableBody.querySelectorAll('tr.group')).filter(r => r.style.display !== 'none' && r.dataset.id) : [];
        
        const isAccExp = currentAccountFilter && currentAccountFilter !== 'ALL';
        const accNameExp = isAccExp ? (accDisplayNames[currentAccountFilter] || currentAccountFilter) : '';

        const visibleData = rows.map((r, idx) => {
            const id = String(r.dataset.id);
            const txn = (window.allTxnsForDate || allTxnsForDate || []).find(t => String(t.id) === id) || 
                        (window.currentTxnsForDownload || currentTxnsForDownload || []).find(t => String(t.id) === id) || { id };
            
            const serialText = r.querySelector('.serial-text')?.textContent.trim() || r.dataset.original || (isAccExp ? ('#' + (rows.length - idx)) : '-');
            return { rowElem: r, txn, serialText };
        });

        const isChargesHidden = window.getAppSetting ? !window.getAppSetting('dtxn_showCharges', true) : (document.getElementById('charges-col-header')?.style.display === 'none');
        const isBalanceHidden = window.getAppSetting ? !window.getAppSetting('dtxn_showBalance', true) : (document.getElementById('balance-col-header')?.style.display === 'none');

        return { visibleData, isAccExp, accNameExp, isChargesHidden, isBalanceHidden };
    };

    if (downloadPdfBtn) {
        downloadPdfBtn.onclick = () => {
            const { visibleData, isAccExp, accNameExp, isChargesHidden, isBalanceHidden } = getExportData();
            
            if (visibleData.length === 0) {
                if (window.Swal) {
                    window.Swal.fire({ icon: 'info', title: 'No Transactions', text: 'There are no visible transactions to download.' });
                } else {
                    alert('No visible transactions to download.');
                }
                return;
            }

            try {
                if (!window.jspdf || !window.jspdf.jsPDF) {
                    alert('PDF library not loaded. Please check your internet connection.');
                    return;
                }

                const doc = new window.jspdf.jsPDF('l', 'mm', 'a4');

                // Header Title
                doc.setFontSize(15);
                doc.setFont('helvetica', 'bold');
                doc.setTextColor(30, 41, 59);
                const titlePeriod = window.isAllTimeSearchMode
                    ? ((document.getElementById('range-from-date')?.value || '') + ' to ' + (document.getElementById('range-to-date')?.value || ''))
                    : currentSelectedDate;
                const titleText = isAccExp ? (accNameExp.toUpperCase() + ' LEDGER REPORT - ' + titlePeriod) : ('DAILY TRANSACTIONS REPORT - ' + titlePeriod);
                doc.text(titleText, 10, 13);

                doc.setFontSize(8.5);
                doc.setFont('helvetica', 'normal');
                doc.setTextColor(100, 116, 139);
                doc.text('Generated on: ' + new Date().toLocaleString('en-IN') + '   |   Visible Rows: ' + visibleData.length, 10, 18);

                // Summary Banner
                if (isAccExp) {
                    const accDayTxns = (window.allTxnsForDate || allTxnsForDate || []).filter(t => t.subAccountDeltas && Math.abs(t.subAccountDeltas[currentAccountFilter] || 0) > 0);
                    const totalCredit = accDayTxns.reduce((sum, t) => sum + ((t.subAccountDeltas && t.subAccountDeltas[currentAccountFilter] > 0) ? t.subAccountDeltas[currentAccountFilter] : 0), 0);
                    const totalDebit = accDayTxns.reduce((sum, t) => sum + ((t.subAccountDeltas && t.subAccountDeltas[currentAccountFilter] < 0) ? Math.abs(t.subAccountDeltas[currentAccountFilter]) : 0), 0);
                    const accOp = (window._onlineBreakdown && window._onlineBreakdown.opening && window._onlineBreakdown.opening[currentAccountFilter] !== undefined ? window._onlineBreakdown.opening[currentAccountFilter] : null) ??
                                  (window._roinetBreakdown && window._roinetBreakdown.opening && window._roinetBreakdown.opening[currentAccountFilter] !== undefined ? window._roinetBreakdown.opening[currentAccountFilter] : null) ??
                                  (window._cgbBreakdown && window._cgbBreakdown.opening && window._cgbBreakdown.opening[currentAccountFilter] !== undefined ? window._cgbBreakdown.opening[currentAccountFilter] : null) ??
                              (currentAccountFilter === 'crgb' && window._crgbBreakdown?.opening !== undefined ? (window._crgbBreakdown.opening.total ?? window._crgbBreakdown.opening) : null) ?? 0;
                    const clBal = (window._onlineBreakdown && window._onlineBreakdown.closing && window._onlineBreakdown.closing[currentAccountFilter] !== undefined ? window._onlineBreakdown.closing[currentAccountFilter] : null) ??
                                  (window._roinetBreakdown && window._roinetBreakdown.closing && window._roinetBreakdown.closing[currentAccountFilter] !== undefined ? window._roinetBreakdown.closing[currentAccountFilter] : null) ??
                                  (window._cgbBreakdown && window._cgbBreakdown.closing && window._cgbBreakdown.closing[currentAccountFilter] !== undefined ? window._cgbBreakdown.closing[currentAccountFilter] : null) ??
                              (currentAccountFilter === 'crgb' && window._crgbBreakdown?.closing !== undefined ? (window._crgbBreakdown.closing.total ?? window._crgbBreakdown.closing) : null) ??
                                  (accOp + totalCredit - totalDebit);

                    doc.setFillColor(238, 242, 255);
                    doc.roundedRect(10, 21, 277, 8, 1.5, 1.5, 'F');
                    doc.setFontSize(8.5);
                    doc.setFont('helvetica', 'bold');
                    doc.setTextColor(67, 56, 202);
                    doc.text('OPENING: Rs. ' + accOp.toLocaleString('en-IN') + '     |     CREDIT (+): +Rs. ' + totalCredit.toLocaleString('en-IN') + '     |     DEBIT (-): -Rs. ' + totalDebit.toLocaleString('en-IN') + '     |     CLOSING: Rs. ' + clBal.toLocaleString('en-IN'), 14, 26);
                } else {
                    doc.setFillColor(241, 245, 249);
                    doc.roundedRect(10, 21, 277, 8, 1.5, 1.5, 'F');
                    doc.setFontSize(8.5);
                    doc.setFont('helvetica', 'bold');
                    doc.setTextColor(51, 65, 85);
                    const cashClEl = document.getElementById('cl-cash')?.textContent.replace(/[^0-9,.-]/g, '') || '';
                    const onlineClEl = document.getElementById('cl-online')?.textContent.replace(/[^0-9,.-]/g, '') || '';
                    const cashClStr = cashClEl ? ('  ->  Closing: Rs. ' + cashClEl) : '';
                    const onlineClStr = onlineClEl ? ('  ->  Closing: Rs. ' + onlineClEl) : '';
                    doc.text('CASH: Opening Rs. ' + currentStartCash.toLocaleString('en-IN') + cashClStr + '       |       ONLINE: Opening Rs. ' + currentStartOnline.toLocaleString('en-IN') + onlineClStr, 14, 26);
                }

                // Table Columns
                const head = ['SL NO.', 'TIME / DATE', 'TXN TYPE', 'PROVIDER / BANK', 'DETAILS', isAccExp ? 'CREDIT / DEBIT' : 'AMOUNT'];
                if (!isChargesHidden) head.push('CHARGES');
                if (!isBalanceHidden || isAccExp) head.push(isAccExp ? (accNameExp.toUpperCase() + ' BAL') : 'BALANCE (C/O)');

                const columnStyles = {};
                let colIdx = 0;
                const showBalCol = !isBalanceHidden || isAccExp;
                columnStyles[colIdx++] = { halign: 'center', cellWidth: 12 };
                columnStyles[colIdx++] = { halign: 'center', cellWidth: 22 };
                columnStyles[colIdx++] = { halign: 'center', cellWidth: 26 };
                columnStyles[colIdx++] = { halign: 'left', cellWidth: (!isChargesHidden && showBalCol) ? 38 : 48 };
                columnStyles[colIdx++] = { halign: 'left', cellWidth: (!isChargesHidden && showBalCol) ? 60 : 75 };
                columnStyles[colIdx++] = { halign: 'right', fontStyle: 'bold', cellWidth: (!isChargesHidden && showBalCol) ? 46 : 50 };
                if (!isChargesHidden) {
                    columnStyles[colIdx++] = { halign: 'right', cellWidth: 23 };
                }
                if (showBalCol) {
                    columnStyles[colIdx++] = { halign: 'right', cellWidth: 50 };
                }

                const tableData = visibleData.map(({ rowElem, txn, serialText }) => {
                    const timeStr = txn.time || (txn.timestamp ? new Date(txn.timestamp.seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--:--');
                    const dateStr = txn.date || currentSelectedDate || '';
                    const formattedType = txn.type === 'CASH_WITHDRAWAL' ? 'Cash Wdrl' :
                                         (txn.type === 'CASH_DEPOSIT' ? 'Cash Dep' : (txn.type ? txn.type.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : 'Unknown'));
                    const typeDisplay = formattedType + (txn.branch ? ('\n' + txn.branch) : '');
                    const pb = formatProviderBankHelper(txn);
                    const det = formatDetailsHelper(txn);
                    const amtInfo = formatAmountHelper(txn, isAccExp, currentAccountFilter);
                    const chgInfo = formatChargesHelper(txn);
                    const balInfo = formatBalanceHelper(txn, isAccExp, currentAccountFilter);

                    const r = [
                        serialText,
                        timeStr + '\n' + dateStr,
                        typeDisplay,
                        pb.display,
                        det.display,
                        amtInfo.pdfDisplay
                    ];
                    if (!isChargesHidden) r.push(chgInfo.pdfDisplay);
                    if (!isBalanceHidden || isAccExp) r.push(balInfo.pdfDisplay);
                    return r;
                });

                // Add Opening Balance Row at the bottom
                if (!window.isAllTimeSearchMode) {
                    if (isAccExp) {
                        const accOp = (window._onlineBreakdown && window._onlineBreakdown.opening && window._onlineBreakdown.opening[currentAccountFilter] !== undefined ? window._onlineBreakdown.opening[currentAccountFilter] : null) ??
                                      (window._roinetBreakdown && window._roinetBreakdown.opening && window._roinetBreakdown.opening[currentAccountFilter] !== undefined ? window._roinetBreakdown.opening[currentAccountFilter] : null) ??
                                      (window._cgbBreakdown && window._cgbBreakdown.opening && window._cgbBreakdown.opening[currentAccountFilter] !== undefined ? window._cgbBreakdown.opening[currentAccountFilter] : null) ??
                              (currentAccountFilter === 'crgb' && window._crgbBreakdown?.opening !== undefined ? (window._crgbBreakdown.opening.total ?? window._crgbBreakdown.opening) : null) ?? 0;
                        const opRowPdf = [
                            '-',
                            '--:--\n' + currentSelectedDate,
                            'Opening Bal',
                            'Starting Balance',
                            'Opening Balance for ' + accNameExp,
                            '-'
                        ];
                        if (!isChargesHidden) opRowPdf.push('-');
                        opRowPdf.push('Bal: Rs. ' + accOp.toLocaleString('en-IN'));
                        tableData.push(opRowPdf);
                    } else {
                        const opRowPdf = [
                            '-',
                            '--:--\n' + currentSelectedDate,
                            'Opening Bal',
                            'Starting Balances',
                            'Opening Balance for ' + currentSelectedDate,
                            '-'
                        ];
                        if (!isChargesHidden) opRowPdf.push('-');
                        if (!isBalanceHidden) opRowPdf.push('C: Rs. ' + currentStartCash.toLocaleString('en-IN') + '\nO: Rs. ' + currentStartOnline.toLocaleString('en-IN'));
                        tableData.push(opRowPdf);
                    }
                }

                doc.autoTable({
                    startY: 32,
                    margin: { left: 10, right: 10, top: 10, bottom: 10 },
                    head: [head],
                    body: tableData,
                    theme: 'grid',
                    headStyles: { fillColor: [79, 70, 229], textColor: 255, fontSize: 7.2, fontStyle: 'bold', halign: 'center', valign: 'middle', cellPadding: 1.8 },
                    alternateRowStyles: { fillColor: [248, 250, 252] },
                    styles: { fontSize: 6.8, cellPadding: 1.5, overflow: 'linebreak', font: 'helvetica', valign: 'middle', textColor: [30, 41, 59] },
                    columnStyles: columnStyles
                });

                const fileNameDate = window.isAllTimeSearchMode ? 'All_Time' : currentSelectedDate;
                const fileNamePrefix = isAccExp ? ('Ledger_' + accNameExp.replace(/[^a-zA-Z0-9_-]/g, '_') + '_') : 'DailyTxn_';
                doc.save(fileNamePrefix + fileNameDate + '.pdf');
            } catch (err) {
                console.error('PDF Generation Error:', err);
                alert('Error generating PDF: ' + err.message);
            }
        };
    }

    if (downloadExcelBtn) {
        downloadExcelBtn.onclick = () => {
            const { visibleData, isAccExp, accNameExp, isChargesHidden, isBalanceHidden } = getExportData();
            
            if (visibleData.length === 0) {
                if (window.Swal) {
                    window.Swal.fire({ icon: 'info', title: 'No Transactions', text: 'There are no visible transactions to download.' });
                } else {
                    alert('No visible transactions to download.');
                }
                return;
            }

            try {
                if (!window.XLSX) {
                    alert('Excel library not loaded. Please check your internet connection.');
                    return;
                }

                const excelData = visibleData.map(({ rowElem, txn, serialText }) => {
                    const timeStr = txn.time || (txn.timestamp ? new Date(txn.timestamp.seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '--:--');
                    const dateStr = txn.date || currentSelectedDate || '';
                    const formattedType = txn.type === 'CASH_WITHDRAWAL' ? 'Cash Wdrl' :
                                         (txn.type === 'CASH_DEPOSIT' ? 'Cash Dep' : (txn.type ? txn.type.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : 'Unknown'));
                    const pb = formatProviderBankHelper(txn);
                    const det = formatDetailsHelper(txn);
                    const amtInfo = formatAmountHelper(txn, isAccExp, currentAccountFilter);
                    const chgInfo = formatChargesHelper(txn);
                    const balInfo = formatBalanceHelper(txn, isAccExp, currentAccountFilter);

                    if (isAccExp) {
                        const rowObj = {
                            'Sl No': serialText,
                            'Time': timeStr,
                            'Date': dateStr,
                            'Txn Type': formattedType,
                            'Branch': txn.branch || '',
                            'Provider / Bank': pb.line1,
                            'Account Details': pb.line2 !== 'NA' ? pb.line2 : '',
                            'Customer Name / Note': det.line1 !== 'NA' ? det.line1 : '',
                            'Details / Remark': det.line2 !== 'NA' ? det.line2 : '',
                            'Txn Amount (Rs)': amtInfo.excelAmount !== null ? amtInfo.excelAmount : '',
                            'Remaining Amount (Rs)': amtInfo.excelRemaining !== null ? amtInfo.excelRemaining : '',
                            'Debit (-) (Rs)': amtInfo.excelDebit !== null ? amtInfo.excelDebit : '',
                            'Credit (+) (Rs)': amtInfo.excelCredit !== null ? amtInfo.excelCredit : ''
                        };
                        if (!isChargesHidden) {
                            rowObj['Charges (Rs)'] = chgInfo.excelCharges || 0;
                            rowObj['Charges Mode'] = chgInfo.excelMode !== 'NA' ? chgInfo.excelMode : '';
                        }
                        rowObj[accNameExp + ' Balance (Rs)'] = balInfo.excelBal;
                        rowObj['Balance Change (Rs)'] = balInfo.excelDiff || 0;
                        rowObj['User Name'] = txn.enteredBy || (txn.type === 'GOLD_SIP' ? 'Auto System' : '');
                        rowObj['Role'] = txn.enteredRole ? String(txn.enteredRole).toUpperCase() : (txn.type === 'GOLD_SIP' ? 'SYSTEM' : '');
                        return rowObj;
                    } else {
                        const rowObj = {
                            'Sl No': serialText,
                            'Time': timeStr,
                            'Date': dateStr,
                            'Txn Type': formattedType,
                            'Branch': txn.branch || '',
                            'Provider / Bank': pb.line1,
                            'Account Info (Dep/Recv)': pb.line2 !== 'NA' ? pb.line2 : '',
                            'Customer Name / Note': det.line1 !== 'NA' ? det.line1 : '',
                            'Details / Remark': det.line2 !== 'NA' ? det.line2 : '',
                            'Amount (Rs)': amtInfo.excelAmount !== null ? amtInfo.excelAmount : (amtInfo.pdfDisplay === 'NA' ? 'NA' : 0)
                        };
                        if (amtInfo.excelRemaining !== null) {
                            rowObj['Remaining Amount (Rs)'] = amtInfo.excelRemaining;
                        }
                        if (!isChargesHidden) {
                            rowObj['Charges (Rs)'] = chgInfo.excelCharges || 0;
                            rowObj['Charges Mode'] = chgInfo.excelMode !== 'NA' ? chgInfo.excelMode : '';
                        }
                        if (!isBalanceHidden) {
                            rowObj['Cash Balance (Rs)'] = balInfo.excelCashBal;
                            rowObj['Cash Change (Rs)'] = balInfo.excelCashDiff || 0;
                            rowObj['Online Balance (Rs)'] = balInfo.excelOnlineBal;
                            rowObj['Online Change (Rs)'] = balInfo.excelOnlineDiff || 0;
                        }
                        rowObj['User Name'] = txn.enteredBy || (txn.type === 'GOLD_SIP' ? 'Auto System' : '');
                        rowObj['Role'] = txn.enteredRole ? String(txn.enteredRole).toUpperCase() : (txn.type === 'GOLD_SIP' ? 'SYSTEM' : '');
                        return rowObj;
                    }
                });

                // Add Opening Balance Row at the bottom
                if (!window.isAllTimeSearchMode) {
                    if (isAccExp) {
                        const accOp = (window._onlineBreakdown && window._onlineBreakdown.opening && window._onlineBreakdown.opening[currentAccountFilter] !== undefined ? window._onlineBreakdown.opening[currentAccountFilter] : null) ??
                                      (window._roinetBreakdown && window._roinetBreakdown.opening && window._roinetBreakdown.opening[currentAccountFilter] !== undefined ? window._roinetBreakdown.opening[currentAccountFilter] : null) ??
                                      (window._cgbBreakdown && window._cgbBreakdown.opening && window._cgbBreakdown.opening[currentAccountFilter] !== undefined ? window._cgbBreakdown.opening[currentAccountFilter] : null) ??
                              (currentAccountFilter === 'crgb' && window._crgbBreakdown?.opening !== undefined ? (window._crgbBreakdown.opening.total ?? window._crgbBreakdown.opening) : null) ?? 0;
                        const opRowExcel = {
                            'Sl No': '-',
                            'Time': '--:--',
                            'Date': currentSelectedDate,
                            'Txn Type': 'Opening Balance',
                            'Branch': '',
                            'Provider / Bank': 'Starting Balance',
                            'Account Details': '',
                            'Customer Name / Note': 'Opening Balance for ' + accNameExp,
                            'Details / Remark': '',
                            'Debit (-) (Rs)': '',
                            'Credit (+) (Rs)': ''
                        };
                        if (!isChargesHidden) {
                            opRowExcel['Charges (Rs)'] = '';
                            opRowExcel['Charges Mode'] = '';
                        }
                        opRowExcel[accNameExp + ' Balance (Rs)'] = accOp;
                        opRowExcel['Balance Change (Rs)'] = '';
                        excelData.push(opRowExcel);
                    } else {
                        const opRowExcel = {
                            'Sl No': '-',
                            'Time': '--:--',
                            'Date': currentSelectedDate,
                            'Txn Type': 'Opening Balance',
                            'Branch': '',
                            'Provider / Bank': 'Starting Balances',
                            'Account Info (Dep/Recv)': '',
                            'Customer Name / Note': 'Opening Balance for ' + currentSelectedDate,
                            'Details / Remark': '',
                            'Amount (Rs)': ''
                        };
                        if (!isChargesHidden) {
                            opRowExcel['Charges (Rs)'] = '';
                            opRowExcel['Charges Mode'] = '';
                        }
                        if (!isBalanceHidden) {
                            opRowExcel['Cash Balance (Rs)'] = currentStartCash;
                            opRowExcel['Cash Change (Rs)'] = '';
                            opRowExcel['Online Balance (Rs)'] = currentStartOnline;
                            opRowExcel['Online Change (Rs)'] = '';
                        }
                        excelData.push(opRowExcel);
                    }
                }

                const ws = window.XLSX.utils.json_to_sheet(excelData);

                // Auto-fit column widths
                const colKeys = Object.keys(excelData[0] || {});
                ws['!cols'] = colKeys.map(k => {
                    let maxLen = k.length;
                    excelData.forEach(row => {
                        const v = row[k];
                        const len = v !== null && v !== undefined ? String(v).length : 0;
                        if (len > maxLen) maxLen = len;
                    });
                    return { wch: Math.min(Math.max(maxLen + 2, 10), 40) };
                });

                const wb = window.XLSX.utils.book_new();
                const sheetName = isAccExp ? (accNameExp.substring(0, 28)) : 'Daily Transactions';
                window.XLSX.utils.book_append_sheet(wb, ws, sheetName);
                const fileNameDate = window.isAllTimeSearchMode ? 'All_Time' : currentSelectedDate;
                const fileNamePrefix = isAccExp ? ('Ledger_' + accNameExp.replace(/[^a-zA-Z0-9_-]/g, '_') + '_') : 'DailyTxn_';
                window.XLSX.writeFile(wb, fileNamePrefix + fileNameDate + '.xlsx');
            } catch (err) {
                console.error('Excel Generation Error:', err);
                alert('Error generating Excel: ' + err.message);
            }
        };
    }

    // Initial load
    if (window.populateBankAccountsDropdown) await populateBankAccountsDropdown();
    loadTransactions(currentSelectedDate);
}

async function startApp() {
    // Disable scrolling to change numbers on input type="number"
    document.addEventListener('wheel', function (e) {
        if (document.activeElement.type === 'number') {
            document.activeElement.blur();
        }
    }, { passive: true });

    // Apply privileged page PIN Protection (Add Entry & Settings)
    protectPrivilegedLinks();

    // Migration & Cleanup in background (don't block initial render)
    migrateToDatabase().catch(e => console.error("Migration failed:", e));
    deduplicateEntries().catch(e => console.error("Dedup failed:", e));

    const modules = [
        { name: 'Settings', fn: initSettings }, // Prioritize Settings
        { name: 'AddEntry', fn: initAddEntry },
        { name: 'Dashboard', fn: initDashboard },
        { name: 'Calculator', fn: initCalculator },
        { name: 'Transactions', fn: initTransactions },
        { name: 'Reports', fn: initReports }, // New module
        { name: 'CreditLedger', fn: initCreditLedger },
        { name: 'DailyTxn', fn: initDailyTxn },
        { name: 'DamagedCurrency', fn: initDamagedCurrency },
        { name: 'BankWithdrawals', fn: initBankWithdrawals },
        { name: 'CustomerDeposit', fn: initCustomerDeposit }
    ];

    await Promise.allSettled(modules.map(async (m) => {
        try {
            await m.fn();
        } catch (err) {
            console.error(`Module ${m.name} failed to init:`, err);
        }
    }));
}

window.showOnlineBreakdown = (data) => {
    if (!data) return;

    const existing = document.getElementById('dynamic-online-breakdown-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'dynamic-online-breakdown-modal';
    modal.className = 'fixed inset-0 z-[9999] flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-3 sm:p-4 animate-in fade-in duration-150';
    modal.onclick = (e) => { if (e.target === modal) modal.remove(); };

    const fmtDiff = (diff) => {
        if (!diff || diff === 0) return '';
        const sign = diff > 0 ? '+' : '';
        const color = diff > 0 
            ? 'text-emerald-600 bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30' 
            : 'text-rose-600 bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/30';
        return '<span class="px-2 py-0.5 rounded-full border text-[10px] font-bold ' + color + '">' + sign + '₹' + Math.abs(diff).toLocaleString('en-IN') + '</span>';
    };

    // Bank Sub-accounts
    const subAccs = data.subAccounts || (window._onlineBreakdown && window._onlineBreakdown.closing) || {};
    const subDeltas = data.subAccountDeltas || (window._onlineBreakdown && window._onlineBreakdown.lastChange) || {};

    const p1Bal = subAccs.online_p1 !== undefined ? subAccs.online_p1 : 0;
    const p2Bal = subAccs.online_p2 !== undefined ? subAccs.online_p2 : 0;
    const p3Bal = subAccs.online_p3 !== undefined ? subAccs.online_p3 : 0;
    const otherBal = subAccs.other || 0;

    const p1Diff = subDeltas.online_p1 || 0;
    const p2Diff = subDeltas.online_p2 || 0;
    const p3Diff = subDeltas.online_p3 || 0;

    const totalBank = (data.bank !== undefined) ? data.bank : (p1Bal + p2Bal + p3Bal + otherBal);

    // CSP Wallets (5 Wallets)
    const cspWallets = data.cspWallets || (window._roinetBreakdown && window._roinetBreakdown.closing) || {};
    const cspDeltas = data.cspWalletDeltas || (window._roinetBreakdown && window._roinetBreakdown.lastChange) || {};

    const airtel1Bal = cspWallets.airtel_1 !== undefined ? cspWallets.airtel_1 : 0;
    const airtel2Bal = cspWallets.airtel_2 !== undefined ? cspWallets.airtel_2 : 0;
    const roinet1Bal = cspWallets.roinet_1 !== undefined ? cspWallets.roinet_1 : 0;
    const roinet2Bal = cspWallets.roinet_2 !== undefined ? cspWallets.roinet_2 : 0;
    const spiceBal = cspWallets.spicemoney !== undefined ? cspWallets.spicemoney : 0;

    const airtel1Diff = cspDeltas.airtel_1 || 0;
    const airtel2Diff = cspDeltas.airtel_2 || 0;
    const roinet1Diff = cspDeltas.roinet_1 || 0;
    const roinet2Diff = cspDeltas.roinet_2 || 0;
    const spiceDiff = cspDeltas.spicemoney || 0;

    const totalCsp = (data.roinet !== undefined) ? data.roinet : (airtel1Bal + airtel2Bal + roinet1Bal + roinet2Bal + spiceBal);
    const totalOnline = ((totalBank || 0) + (totalCsp || 0) + (data.jio || 0) + (data.crgb || 0) + (data.pending || 0));

    const renderMainView = () => {
        return '<div class="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-150 border border-slate-200 dark:border-slate-800">' +
            '<div class="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-slate-800 dark:to-slate-800/80">' +
                '<div class="flex items-center gap-2.5">' +
                    '<div class="size-8 rounded-xl bg-blue-500/10 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400 flex items-center justify-center">' +
                        '<span class="material-symbols-outlined text-lg">account_balance_wallet</span>' +
                    '</div>' +
                    '<div>' +
                        '<h3 class="text-base font-black text-slate-800 dark:text-slate-100 tracking-tight leading-none">Online Breakdown</h3>' +
                        '<p class="text-[10px] font-bold text-slate-400 uppercase tracking-widest mt-1">Transaction Snapshot</p>' +
                    '</div>' +
                '</div>' +
                '<button onclick="document.getElementById(\'dynamic-online-breakdown-modal\')?.remove()" class="size-8 flex items-center justify-center rounded-full hover:bg-slate-200/50 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 transition-colors">' +
                    '<span class="material-symbols-outlined text-lg">close</span>' +
                '</button>' +
            '</div>' +
            
            '<div class="p-4 flex flex-col gap-2">' +
                '<!-- Bank Account Button (Clickable to open 3 accounts detail) -->' +
                '<div id="open-bank-accounts-btn" class="flex items-center justify-between p-3 rounded-2xl bg-gradient-to-r from-blue-50/80 to-indigo-50/50 dark:from-blue-900/20 dark:to-indigo-900/15 border-2 border-blue-300/80 dark:border-blue-500/40 group hover:border-blue-500 hover:shadow-md cursor-pointer transition-all duration-200" title="Click to view online(parsu), online(dalai), online(shop) accounts">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl text-blue-600 dark:text-blue-400 bg-blue-100/90 dark:bg-blue-500/20 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">account_balance</span>' +
                        '</div>' +
                        '<div>' +
                            '<span class="text-sm font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5 leading-none">' +
                                'Bank Account' +
                                '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-blue-100 dark:bg-blue-500/20 text-blue-600 dark:text-blue-400">3 Accounts</span>' +
                            '</span>' +
                            '<span class="text-[10px] font-bold text-blue-500 dark:text-blue-400 flex items-center gap-0.5 mt-1 group-hover:underline">' +
                                '<span>View Parsu, Dalai, Shop</span>' +
                                '<span class="material-symbols-outlined text-[13px] group-hover:translate-x-0.5 transition-transform">arrow_forward</span>' +
                            '</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + (totalBank || 0).toLocaleString('en-IN') + '</span>' +
                        fmtDiff(data.diffBank) +
                    '</div>' +
                '</div>' +

                '<!-- CSP Wallet Button (Clickable to open 5 wallets detail) -->' +
                '<div id="open-csp-wallets-btn" class="flex items-center justify-between p-3 rounded-2xl bg-gradient-to-r from-orange-50/80 to-amber-50/50 dark:from-orange-900/20 dark:to-amber-900/15 border-2 border-orange-300/80 dark:border-orange-500/40 group hover:border-orange-500 hover:shadow-md cursor-pointer transition-all duration-200" title="Click to view Airtel, Roinet, SpiceMoney wallets">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl text-orange-600 dark:text-orange-400 bg-orange-100/90 dark:bg-orange-500/20 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">account_balance_wallet</span>' +
                        '</div>' +
                        '<div>' +
                            '<span class="text-sm font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5 leading-none">' +
                                'CSP Wallet' +
                                '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-orange-100 dark:bg-orange-500/20 text-orange-600 dark:text-orange-400">5 Wallets</span>' +
                            '</span>' +
                            '<span class="text-[10px] font-bold text-orange-500 dark:text-orange-400 flex items-center gap-0.5 mt-1 group-hover:underline">' +
                                '<span>View Airtel, Roinet, Spice</span>' +
                                '<span class="material-symbols-outlined text-[13px] group-hover:translate-x-0.5 transition-transform">arrow_forward</span>' +
                            '</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + (totalCsp || 0).toLocaleString('en-IN') + '</span>' +
                        fmtDiff(data.diffRoinet) +
                    '</div>' +
                '</div>' +

                '<!-- Jio POS -->' +
                '<div class="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-700/60">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-8 rounded-lg text-rose-600 bg-rose-100/50 dark:bg-rose-500/20 flex items-center justify-center shrink-0">' +
                            '<span class="material-symbols-outlined text-base">phone_iphone</span>' +
                        '</div>' +
                        '<span class="text-sm font-bold text-slate-700 dark:text-slate-200">Jio POS</span>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + (data.jio || 0).toLocaleString('en-IN') + '</span>' +
                        fmtDiff(data.diffJio) +
                    '</div>' +
                '</div>' +

                '<!-- CRGB BC -->' +
                '<div class="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-700/60">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-8 rounded-lg text-indigo-600 bg-indigo-100/50 dark:bg-indigo-500/20 flex items-center justify-center shrink-0">' +
                            '<span class="material-symbols-outlined text-base">store</span>' +
                        '</div>' +
                        '<span class="text-sm font-bold text-slate-700 dark:text-slate-200">CRGB BC</span>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + (data.crgb || 0).toLocaleString('en-IN') + '</span>' +
                        fmtDiff(data.diffCrgb) +
                    '</div>' +
                '</div>' +

                '<!-- Pending Txns -->' +
                '<div onclick="window.location.href=\'pending-code.html\'" class="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-700/60 cursor-pointer hover:bg-amber-50/50 dark:hover:bg-amber-950/20 hover:border-amber-300 dark:hover:border-amber-700/50 transition-all group" title="Click to open Pending page">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-8 rounded-lg text-amber-600 bg-amber-100/50 dark:bg-amber-500/20 flex items-center justify-center shrink-0 group-hover:scale-110 transition-transform">' +
                            '<span class="material-symbols-outlined text-base">pending_actions</span>' +
                        '</div>' +
                        '<span class="text-sm font-bold text-slate-700 dark:text-slate-200 group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">Pending Txns</span>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + (data.pending || 0).toLocaleString('en-IN') + '</span>' +
                        fmtDiff(data.diffPending) +
                    '</div>' +
                '</div>' +
            '</div>' +

            '<div class="px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 flex items-center justify-between">' +
                '<span class="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Online</span>' +
                '<span class="text-lg font-black text-blue-600 dark:text-blue-400 font-mono">₹' + totalOnline.toLocaleString('en-IN') + '</span>' +
            '</div>' +
        '</div>';
    };

    const renderBankAccountsView = () => {
        return '<div class="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-150 border border-slate-200 dark:border-slate-800">' +
            '<div class="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-gradient-to-r from-blue-600 to-indigo-600 text-white">' +
                '<div class="flex items-center gap-2">' +
                    '<button id="back-to-online-bd-btn" class="size-8 flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors" title="Back to Online Breakdown">' +
                        '<span class="material-symbols-outlined text-lg">arrow_back</span>' +
                    '</button>' +
                    '<div>' +
                        '<h3 class="text-white font-black text-base leading-none">Bank Accounts</h3>' +
                        '<p class="text-white/70 text-[10px] font-bold uppercase tracking-widest mt-1">3 Accounts Detail</p>' +
                    '</div>' +
                '</div>' +
                '<button onclick="document.getElementById(\'dynamic-online-breakdown-modal\')?.remove()" class="size-8 flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors">' +
                    '<span class="material-symbols-outlined text-lg">close</span>' +
                '</button>' +
            '</div>' +

            '<div class="p-4 flex flex-col gap-2.5">' +
                '<!-- 1. online(parsu) -->' +
                '<div onclick="if (window.selectAccountFilter) { window.selectAccountFilter(\'online_p1\'); document.getElementById(\'dynamic-online-breakdown-modal\')?.remove(); }" class="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 hover:border-blue-500 hover:bg-blue-50/50 dark:hover:bg-blue-500/10 cursor-pointer transition-all duration-150 group" title="Click to view online(parsu) ledger">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">person</span>' +
                        '</div>' +
                        '<div>' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="text-sm font-black text-slate-800 dark:text-slate-100 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors">online(parsu)</span>' +
                                '<span class="material-symbols-outlined text-[13px] text-slate-400 group-hover:text-blue-500 opacity-0 group-hover:opacity-100 transition-opacity">open_in_new</span>' +
                            '</div>' +
                            '<span class="text-[10px] font-bold text-slate-400">Parsu Bank Account</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + p1Bal.toLocaleString('en-IN') + '</span>' +
                        fmtDiff(p1Diff) +
                    '</div>' +
                '</div>' +

                '<!-- 2. online(dalai) -->' +
                '<div onclick="if (window.selectAccountFilter) { window.selectAccountFilter(\'online_p3\'); document.getElementById(\'dynamic-online-breakdown-modal\')?.remove(); }" class="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 hover:border-blue-500 hover:bg-blue-50/50 dark:hover:bg-blue-500/10 cursor-pointer transition-all duration-150 group" title="Click to view online(dalai) ledger">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">badge</span>' +
                        '</div>' +
                        '<div>' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="text-sm font-black text-slate-800 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">online(dalai)</span>' +
                                '<span class="material-symbols-outlined text-[13px] text-slate-400 group-hover:text-indigo-500 opacity-0 group-hover:opacity-100 transition-opacity">open_in_new</span>' +
                            '</div>' +
                            '<span class="text-[10px] font-bold text-slate-400">Dalai Bank Account</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + p3Bal.toLocaleString('en-IN') + '</span>' +
                        fmtDiff(p3Diff) +
                    '</div>' +
                '</div>' +

                '<!-- 3. online(shop) -->' +
                '<div onclick="if (window.selectAccountFilter) { window.selectAccountFilter(\'online_p2\'); document.getElementById(\'dynamic-online-breakdown-modal\')?.remove(); }" class="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 hover:border-blue-500 hover:bg-blue-50/50 dark:hover:bg-blue-500/10 cursor-pointer transition-all duration-150 group" title="Click to view online(shop) ledger">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">storefront</span>' +
                        '</div>' +
                        '<div>' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="text-sm font-black text-slate-800 dark:text-slate-100 group-hover:text-cyan-600 dark:group-hover:text-cyan-400 transition-colors">online(shop)</span>' +
                                '<span class="material-symbols-outlined text-[13px] text-slate-400 group-hover:text-cyan-500 opacity-0 group-hover:opacity-100 transition-opacity">open_in_new</span>' +
                            '</div>' +
                            '<span class="text-[10px] font-bold text-slate-400">Shop Bank Account</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + p2Bal.toLocaleString('en-IN') + '</span>' +
                        fmtDiff(p2Diff) +
                    '</div>' +
                '</div>' +

                (otherBal !== 0 ? (
                '<!-- Other Account -->' +
                '<div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800 text-xs">' +
                    '<span class="text-slate-500 font-bold">Other Online</span>' +
                    '<span class="font-bold text-slate-700 dark:text-slate-300 font-mono">₹' + otherBal.toLocaleString('en-IN') + '</span>' +
                '</div>'
                ) : '') +
            '</div>' +

            '<div class="px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 flex items-center justify-between">' +
                '<span class="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Bank Balance</span>' +
                '<span class="text-lg font-black text-blue-600 dark:text-blue-400 font-mono">₹' + (totalBank || 0).toLocaleString('en-IN') + '</span>' +
            '</div>' +
        '</div>';
    };

    const renderCspWalletsView = () => {
        return '<div class="bg-white dark:bg-slate-900 rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-150 border border-slate-200 dark:border-slate-800">' +
            '<div class="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-gradient-to-r from-orange-500 via-amber-500 to-orange-600 text-white">' +
                '<div class="flex items-center gap-2">' +
                    '<button id="back-to-online-bd-btn" class="size-8 flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors" title="Back to Online Breakdown">' +
                        '<span class="material-symbols-outlined text-lg">arrow_back</span>' +
                    '</button>' +
                    '<div>' +
                        '<h3 class="text-white font-black text-base leading-none">CSP Wallets</h3>' +
                        '<p class="text-white/80 text-[10px] font-bold uppercase tracking-widest mt-1">5 Wallets Detail</p>' +
                    '</div>' +
                '</div>' +
                '<button onclick="document.getElementById(\'dynamic-online-breakdown-modal\')?.remove()" class="size-8 flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors">' +
                    '<span class="material-symbols-outlined text-lg">close</span>' +
                '</button>' +
            '</div>' +

            '<div class="p-4 flex flex-col gap-2">' +
                '<!-- 1. Airtel(parsu) -->' +
                '<div onclick="if (window.selectAccountFilter) { window.selectAccountFilter(\'airtel_1\'); document.getElementById(\'dynamic-online-breakdown-modal\')?.remove(); }" class="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 hover:border-red-500 hover:bg-red-50/50 dark:hover:bg-red-500/10 cursor-pointer transition-all duration-150 group" title="Click to view Airtel(parsu) ledger">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl bg-red-500/15 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">sim_card</span>' +
                        '</div>' +
                        '<div>' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="text-sm font-black text-slate-800 dark:text-slate-100 group-hover:text-red-600 dark:group-hover:text-red-400 transition-colors">Airtel(parsu)</span>' +
                                '<span class="material-symbols-outlined text-[13px] text-slate-400 group-hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity">open_in_new</span>' +
                            '</div>' +
                            '<span class="text-[10px] font-bold text-slate-400">Parsu Airtel Wallet</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + airtel1Bal.toLocaleString('en-IN') + '</span>' +
                        fmtDiff(airtel1Diff) +
                    '</div>' +
                '</div>' +

                '<!-- 2. Airtel(dalai) -->' +
                '<div onclick="if (window.selectAccountFilter) { window.selectAccountFilter(\'airtel_2\'); document.getElementById(\'dynamic-online-breakdown-modal\')?.remove(); }" class="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 hover:border-red-500 hover:bg-red-50/50 dark:hover:bg-red-500/10 cursor-pointer transition-all duration-150 group" title="Click to view Airtel(dalai) ledger">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl bg-red-500/15 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">sim_card</span>' +
                        '</div>' +
                        '<div>' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="text-sm font-black text-slate-800 dark:text-slate-100 group-hover:text-red-600 dark:group-hover:text-red-400 transition-colors">Airtel(dalai)</span>' +
                                '<span class="material-symbols-outlined text-[13px] text-slate-400 group-hover:text-red-500 opacity-0 group-hover:opacity-100 transition-opacity">open_in_new</span>' +
                            '</div>' +
                            '<span class="text-[10px] font-bold text-slate-400">Dalai Airtel Wallet</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + airtel2Bal.toLocaleString('en-IN') + '</span>' +
                        fmtDiff(airtel2Diff) +
                    '</div>' +
                '</div>' +

                '<!-- 3. Roinet(parsu) -->' +
                '<div onclick="if (window.selectAccountFilter) { window.selectAccountFilter(\'roinet_1\'); document.getElementById(\'dynamic-online-breakdown-modal\')?.remove(); }" class="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 hover:border-orange-500 hover:bg-orange-50/50 dark:hover:bg-orange-500/10 cursor-pointer transition-all duration-150 group" title="Click to view Roinet(parsu) ledger">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">payments</span>' +
                        '</div>' +
                        '<div>' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="text-sm font-black text-slate-800 dark:text-slate-100 group-hover:text-orange-600 dark:group-hover:text-orange-400 transition-colors">Roinet(parsu)</span>' +
                                '<span class="material-symbols-outlined text-[13px] text-slate-400 group-hover:text-orange-500 opacity-0 group-hover:opacity-100 transition-opacity">open_in_new</span>' +
                            '</div>' +
                            '<span class="text-[10px] font-bold text-slate-400">Parsu Roinet Wallet</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + roinet1Bal.toLocaleString('en-IN') + '</span>' +
                        fmtDiff(roinet1Diff) +
                    '</div>' +
                '</div>' +

                '<!-- 4. Roinet(dalai) -->' +
                '<div onclick="if (window.selectAccountFilter) { window.selectAccountFilter(\'roinet_2\'); document.getElementById(\'dynamic-online-breakdown-modal\')?.remove(); }" class="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 hover:border-orange-500 hover:bg-orange-50/50 dark:hover:bg-orange-500/10 cursor-pointer transition-all duration-150 group" title="Click to view Roinet(dalai) ledger">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl bg-orange-500/15 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">payments</span>' +
                        '</div>' +
                        '<div>' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="text-sm font-black text-slate-800 dark:text-slate-100 group-hover:text-orange-600 dark:group-hover:text-orange-400 transition-colors">Roinet(dalai)</span>' +
                                '<span class="material-symbols-outlined text-[13px] text-slate-400 group-hover:text-orange-500 opacity-0 group-hover:opacity-100 transition-opacity">open_in_new</span>' +
                            '</div>' +
                            '<span class="text-[10px] font-bold text-slate-400">Dalai Roinet Wallet</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + roinet2Bal.toLocaleString('en-IN') + '</span>' +
                        fmtDiff(roinet2Diff) +
                    '</div>' +
                '</div>' +

                '<!-- 5. SpiceMoney -->' +
                '<div onclick="if (window.selectAccountFilter) { window.selectAccountFilter(\'spicemoney\'); document.getElementById(\'dynamic-online-breakdown-modal\')?.remove(); }" class="flex items-center justify-between p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60 hover:border-amber-500 hover:bg-amber-50/50 dark:hover:bg-amber-500/10 cursor-pointer transition-all duration-150 group" title="Click to view SpiceMoney ledger">' +
                    '<div class="flex items-center gap-3">' +
                        '<div class="size-9 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">' +
                            '<span class="material-symbols-outlined text-lg">account_balance_wallet</span>' +
                        '</div>' +
                        '<div>' +
                            '<div class="flex items-center gap-1.5">' +
                                '<span class="text-sm font-black text-slate-800 dark:text-slate-100 group-hover:text-amber-600 dark:group-hover:text-amber-400 transition-colors">SpiceMoney</span>' +
                                '<span class="material-symbols-outlined text-[13px] text-slate-400 group-hover:text-amber-500 opacity-0 group-hover:opacity-100 transition-opacity">open_in_new</span>' +
                            '</div>' +
                            '<span class="text-[10px] font-bold text-slate-400">Spice Money Wallet</span>' +
                        '</div>' +
                    '</div>' +
                    '<div class="flex flex-col items-end gap-1">' +
                        '<span class="text-sm font-black text-slate-900 dark:text-white font-mono">₹' + spiceBal.toLocaleString('en-IN') + '</span>' +
                        fmtDiff(spiceDiff) +
                    '</div>' +
                '</div>' +
            '</div>' +

            '<div class="px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/50 flex items-center justify-between">' +
                '<span class="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total CSP Balance</span>' +
                '<span class="text-lg font-black text-orange-600 dark:text-orange-400 font-mono">₹' + (totalCsp || 0).toLocaleString('en-IN') + '</span>' +
            '</div>' +
        '</div>';
    };

    const attachListeners = () => {
        const bankBtn = modal.querySelector('#open-bank-accounts-btn');
        if (bankBtn) {
            bankBtn.onclick = () => {
                modal.innerHTML = renderBankAccountsView();
                attachListeners();
            };
        }
        const cspBtn = modal.querySelector('#open-csp-wallets-btn');
        if (cspBtn) {
            cspBtn.onclick = () => {
                modal.innerHTML = renderCspWalletsView();
                attachListeners();
            };
        }
        const backBtn = modal.querySelector('#back-to-online-bd-btn');
        if (backBtn) {
            backBtn.onclick = () => {
                modal.innerHTML = renderMainView();
                attachListeners();
            };
        }
    };

    modal.innerHTML = renderMainView();
    attachListeners();
    document.body.appendChild(modal);
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startApp);
} else {
    startApp();
}


const DAILY_SEVEN_ACCENTS = ['#f59e0b', '#3b82f6', '#f43f5e', '#10b981', '#06b6d4', '#7f13ec', '#ec4899'];

function syncDailyAutoAccentTheme() {
    const isAutoDaily = localStorage.getItem('biz_accent_auto_daily') !== 'false';
    const todayHex = DAILY_SEVEN_ACCENTS[new Date().getDay()] || '#3b82f6';
    if (isAutoDaily) {
        localStorage.setItem('biz_accent_color', todayHex);
    }
    const hex = localStorage.getItem('biz_accent_color') || todayHex;
    if (hex) {
        let styleEl = document.getElementById('dynamic-accent-styles');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'dynamic-accent-styles';
            document.head.appendChild(styleEl);
        }
        styleEl.innerHTML = `
            :root { --color-primary: ${hex} !important; }
            .text-primary { color: ${hex} !important; }
            .bg-primary { background-color: ${hex} !important; }
            .border-primary { border-color: ${hex} !important; }
            .border-primary\\/10 { border-color: ${hex}1a !important; }
            .border-primary\\/20 { border-color: ${hex}33 !important; }
            .bg-primary\\/5 { background-color: ${hex}0d !important; }
            .bg-primary\\/10 { background-color: ${hex}1a !important; }
            .hover\\:bg-primary\\/5:hover { background-color: ${hex}0d !important; }
            .hover\\:bg-primary\\/10:hover { background-color: ${hex}1a !important; }
            .peer-checked\\:bg-purple-600:checked ~ div, .peer-checked\\:bg-purple-600:peer-checked { background-color: ${hex} !important; }
            .shadow-primary\\/20 { --tw-shadow-color: ${hex}33 !important; }
        `;

        const hexVal = document.getElementById('accent-hex-value');
        if (hexVal) {
            hexVal.innerText = hex;
            hexVal.style.color = hex;
        }
        const autoChk = document.getElementById('toggle-accent-auto-daily');
        if (autoChk) autoChk.checked = isAutoDaily;
        const modeLbl = document.getElementById('accent-mode-label');
        if (modeLbl) {
            const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
            modeLbl.textContent = isAutoDaily ? `Auto Daily (${days[new Date().getDay()]}):` : 'Manual Accent:';
        }
        const picker = document.getElementById('accent-picker-container');
        if (picker) {
            const btns = picker.querySelectorAll('.accent-btn');
            btns.forEach(b => {
                b.classList.remove('scale-110', 'ring-2', 'ring-offset-2', 'dark:ring-offset-slate-900');
                b.style.borderColor = 'transparent';
                b.style.boxShadow = 'none';
                b.classList.add('border-transparent');
                if ((b.getAttribute('data-color') || '').toLowerCase() === hex.toLowerCase()) {
                    b.classList.add('scale-110', 'ring-2', 'ring-offset-2', 'dark:ring-offset-slate-900');
                    b.style.borderColor = '#ffffff';
                    b.style.boxShadow = '0 10px 15px -3px rgba(0, 0, 0, 0.1)';
                    b.style.setProperty('--tw-ring-color', hex);
                    b.classList.remove('border-transparent');
                }
            });
        }
    }
}

syncDailyAutoAccentTheme();
window.addEventListener('appSettingsUpdated', syncDailyAutoAccentTheme);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && localStorage.getItem('biz_accent_auto_daily') !== 'false') {
        syncDailyAutoAccentTheme();
    }
});
