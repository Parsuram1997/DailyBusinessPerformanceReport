import {
    db,
    doc,
    setDoc,
    serverTimestamp,
    collection,
    onSnapshot
} from "./firebase-config.js";
import { deleteDoc } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";
import { BANK_CATALOG, findBankMeta, renderBankLogoHtml } from "./mab-banks.js";

export const WAIT_30M_MS = 30 * 60 * 1000;
export const LOCK_24H_MS = 24 * 60 * 60 * 1000;
const LOGS_COLLECTION = "upi_cash_withdrawals";
const ACCOUNTS_COLLECTION = "upi_cash_accounts";
const MODE_STORAGE_KEY = "upi_cash_cooldown_mode";
const SOUND_STORAGE_KEY = "upi_cash_alert_sound";

/**
 * Resolve canonical bank metadata (id, full name, short name) without requiring account numbers.
 */
export function resolveBankInfo(bankIdOrName) {
    const raw = String(bankIdOrName || "").trim();
    const meta = findBankMeta(raw);
    if (meta && meta.id !== "other") {
        return { bankId: meta.id, bankName: meta.name, short: meta.short };
    }
    const clean = toTitleCase(raw || "State Bank of India (SBI)");
    const fallbackMeta = findBankMeta("sbi");
    if (!raw && fallbackMeta) {
        return { bankId: fallbackMeta.id, bankName: fallbackMeta.name, short: fallbackMeta.short };
    }
    return {
        bankId: meta?.id || "",
        bankName: clean,
        short: clean.slice(0, 10)
    };
}

function getCanonicalBankKey(bankId, bankName) {
    const info = resolveBankInfo(bankId || bankName);
    return info.bankId ? `bank::${info.bankId}` : `name::${info.bankName.toLowerCase().replace(/\s+/g, " ")}`;
}

/**
 * Pure cooldown evaluator for ONE MOBILE NUMBER (Max 2 payments total per cycle across ALL banks).
 * Rule:
 *   - 0/2 on mobile -> Every bank READY_FIRST
 *   - 1/2 on mobile (paid on bankKey1 at t1):
 *       -> Different bank on same mobile: INSTANT READY_SECOND (no 30m wait!)
 *       -> Same bank (bankKey1): WAIT_30M until t1 + 30m, then READY_SECOND
 *   - 2/2 on mobile -> LOCKED_24H on ENTIRE mobile (all banks locked until +24h)!
 */
export function computeMobileCycleState(mobileLogsAsc, mode = "AFTER_SECOND", nowMs = Date.now(), targetBankKey = null) {
    const valid = (Array.isArray(mobileLogsAsc) ? mobileLogsAsc : [])
        .filter((p) => p && Number.isFinite(Number(p.timestampMs)))
        .slice()
        .sort((a, b) => Number(a.timestampMs) - Number(b.timestampMs));

    let cycle = [];
    for (const p of valid) {
        const ts = Number(p.timestampMs);
        if (cycle.length === 0) {
            cycle = [p];
        } else if (cycle.length === 1) {
            if (ts - Number(cycle[0].timestampMs) >= LOCK_24H_MS) {
                cycle = [p];
            } else {
                cycle.push(p);
            }
        } else {
            const last = cycle[cycle.length - 1];
            const baseUnlock = mode === "ROLLING_24H"
                ? Number(cycle[0].timestampMs) + LOCK_24H_MS
                : Number(last.timestampMs) + LOCK_24H_MS;
            if (ts >= baseUnlock) {
                cycle = [p];
            } else {
                cycle.push(p);
            }
        }
    }

    if (cycle.length === 1) {
        if (nowMs - Number(cycle[0].timestampMs) >= LOCK_24H_MS) {
            cycle = [];
        }
    } else if (cycle.length >= 2) {
        const last = cycle[cycle.length - 1];
        const unlockAt24 = mode === "ROLLING_24H"
            ? Math.max(Number(cycle[0].timestampMs) + LOCK_24H_MS, Number(last.timestampMs))
            : Number(last.timestampMs) + LOCK_24H_MS;
        if (nowMs >= unlockAt24) {
            cycle = [];
        }
    }

    // State 0/2 -> Fresh cycle open for all banks
    if (cycle.length === 0) {
        return {
            status: "READY_FIRST",
            mobileStatus: "READY_FIRST",
            isReady: true,
            usedCount: 0,
            maxCount: 2,
            remainingMs: 0,
            unlockAtMs: null,
            progressPct: 100,
            cyclePayments: [],
            allPayments: valid
        };
    }

    // State 1/2 -> Same bank waits 30m; DIFFERENT bank on same mobile is INSTANT READY!
    if (cycle.length === 1) {
        const firstTxn = cycle[0];
        const firstTs = Number(firstTxn.timestampMs);
        const firstBankKey = getCanonicalBankKey(firstTxn.bankId, firstTxn.bankName || firstTxn.accountName);
        const unlock30Ms = firstTs + WAIT_30M_MS;
        const within30m = nowMs < unlock30Ms;

        // Evaluate specifically for targetBankKey if provided
        if (targetBankKey !== null) {
            const isSameBank = targetBankKey === firstBankKey;
            if (isSameBank && within30m) {
                const elapsed = Math.max(0, nowMs - firstTs);
                return {
                    status: "WAIT_30M",
                    mobileStatus: "ONE_USED",
                    isReady: false,
                    isDifferentBankInstant: false,
                    usedCount: 1,
                    maxCount: 2,
                    remainingMs: unlock30Ms - nowMs,
                    unlockAtMs: unlock30Ms,
                    progressPct: Math.min(100, Math.max(0, (elapsed / WAIT_30M_MS) * 100)),
                    cyclePayments: cycle,
                    allPayments: valid
                };
            }
            return {
                status: "READY_SECOND",
                mobileStatus: "ONE_USED",
                isReady: true,
                isDifferentBankInstant: !isSameBank,
                usedCount: 1,
                maxCount: 2,
                remainingMs: 0,
                unlockAtMs: null,
                progressPct: 100,
                cyclePayments: cycle,
                allPayments: valid
            };
        }

        // Mobile-summary view when no specific bank selected
        if (within30m) {
            const elapsed = Math.max(0, nowMs - firstTs);
            return {
                status: "WAIT_30M",
                mobileStatus: "ONE_USED",
                isReady: false,
                usedCount: 1,
                maxCount: 2,
                remainingMs: unlock30Ms - nowMs,
                unlockAtMs: unlock30Ms,
                progressPct: Math.min(100, Math.max(0, (elapsed / WAIT_30M_MS) * 100)),
                cyclePayments: cycle,
                allPayments: valid
            };
        }
        return {
            status: "READY_SECOND",
            mobileStatus: "ONE_USED",
            isReady: true,
            usedCount: 1,
            maxCount: 2,
            remainingMs: 0,
            unlockAtMs: null,
            progressPct: 100,
            cyclePayments: cycle,
            allPayments: valid
        };
    }

    // State 2/2 -> ENTIRE MOBILE NUMBER LOCKED FOR 24 HOURS!
    const firstTs = Number(cycle[0].timestampMs);
    const lastTs = Number(cycle[cycle.length - 1].timestampMs);
    const unlockAtMs = mode === "ROLLING_24H"
        ? Math.max(firstTs + LOCK_24H_MS, lastTs)
        : lastTs + LOCK_24H_MS;
    const totalWindow = Math.max(1, unlockAtMs - lastTs);
    const elapsed = Math.max(0, nowMs - lastTs);

    return {
        status: "LOCKED_24H",
        mobileStatus: "LOCKED_24H",
        isReady: false,
        usedCount: 2,
        maxCount: 2,
        remainingMs: Math.max(0, unlockAtMs - nowMs),
        unlockAtMs,
        progressPct: Math.min(100, Math.max(0, (elapsed / totalWindow) * 100)),
        cyclePayments: cycle,
        allPayments: valid
    };
}

/**
 * Group saved banks + withdrawal logs by mobile number.
 * Max 2 payments total per mobile cycle across ALL banks on that mobile:
 *   - 2nd payment on DIFFERENT bank = INSTANT (no 30m wait!)
 *   - Once 2/2 payments are used on the mobile, ALL banks under that mobile lock for 24h.
 */
export function buildMobileGroupsWithAccounts(savedAccounts, logs, mode = "AFTER_SECOND", nowMs = Date.now()) {
    const mobileMap = new Map();

    const ensureMobile = (mobile) => {
        if (!mobileMap.has(mobile)) {
            mobileMap.set(mobile, {
                mobile,
                holderName: "",
                accountsByBankKey: new Map(),
                allMobileLogs: []
            });
        }
        return mobileMap.get(mobile);
    };

    for (const acc of savedAccounts || []) {
        const mob = normalizeMobile(acc?.mobile);
        if (mob.length !== 10) continue;
        const mGroup = ensureMobile(mob);
        if (acc.holderName && !mGroup.holderName) mGroup.holderName = acc.holderName.trim();

        const rawBank = acc.bankId || acc.bankName || acc.accountName;
        const info = resolveBankInfo(rawBank);
        const bankKey = getCanonicalBankKey(info.bankId, info.bankName);
        if (!mGroup.accountsByBankKey.has(bankKey)) {
            mGroup.accountsByBankKey.set(bankKey, {
                key: bankKey,
                savedId: acc.id || null,
                mobile: mob,
                bankId: info.bankId,
                bankShort: info.short,
                accountName: info.bankName,
                holderName: toTitleCase(acc.holderName || ""),
                app: acc.app || "PhonePe",
                logs: []
            });
        }
    }

    for (const log of logs || []) {
        const mob = normalizeMobile(log?.mobile);
        if (mob.length !== 10 || !Number.isFinite(Number(log?.timestampMs))) continue;
        const mGroup = ensureMobile(mob);
        mGroup.allMobileLogs.push(log);
        if (log.name && !mGroup.holderName) mGroup.holderName = toTitleCase(log.name);

        const rawBank = log.bankId || log.bankName || log.accountName || "State Bank of India (SBI)";
        const info = resolveBankInfo(rawBank);
        const bankKey = getCanonicalBankKey(info.bankId, info.bankName);

        if (!mGroup.accountsByBankKey.has(bankKey)) {
            mGroup.accountsByBankKey.set(bankKey, {
                key: bankKey,
                savedId: null,
                mobile: mob,
                bankId: info.bankId,
                bankShort: info.short,
                accountName: info.bankName,
                holderName: toTitleCase(log.name || ""),
                app: log.app || "PhonePe",
                logs: []
            });
        }
        mGroup.accountsByBankKey.get(bankKey).logs.push(log);
    }

    const groups = [];
    for (const mGroup of mobileMap.values()) {
        const mobileLogsAsc = mGroup.allMobileLogs
            .slice()
            .sort((a, b) => Number(a.timestampMs) - Number(b.timestampMs));

        // Overall mobile cycle state (0/2, 1/2, or 2/2 Locked 24h)
        const mobileState = computeMobileCycleState(mobileLogsAsc, mode, nowMs, null);

        const accounts = [];
        for (const acc of mGroup.accountsByBankKey.values()) {
            const state = computeMobileCycleState(mobileLogsAsc, mode, nowMs, acc.key);
            const accLogsAsc = acc.logs.slice().sort((a, b) => Number(a.timestampMs) - Number(b.timestampMs));
            const latestTs = accLogsAsc.length ? Number(accLogsAsc[accLogsAsc.length - 1].timestampMs) : 0;
            const todayTotal = accLogsAsc
                .filter((r) => isSameCalendarDay(Number(r.timestampMs), nowMs))
                .reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
            accounts.push({
                ...acc,
                state,
                latestTimestampMs: latestTs,
                todayTotal,
                totalCount: accLogsAsc.length
            });
        }

        // Keep banks inside a mobile card in stable alphabetical order so positions never jump
        accounts.sort((a, b) => a.accountName.localeCompare(b.accountName));

        const readyAccounts = accounts.filter((a) => a.state.isReady).length;
        const wait30Accounts = accounts.filter((a) => a.state.status === "WAIT_30M").length;
        const lockedAccounts = accounts.filter((a) => a.state.status === "LOCKED_24H").length;
        const todayTotal = mobileLogsAsc
            .filter((r) => isSameCalendarDay(Number(r.timestampMs), nowMs))
            .reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
        const latestTimestampMs = mobileLogsAsc.length
            ? Number(mobileLogsAsc[mobileLogsAsc.length - 1].timestampMs)
            : 0;
        const nextUnlockMs = accounts
            .filter((a) => !a.state.isReady && a.state.unlockAtMs)
            .reduce((mn, a) => (mn === null ? a.state.unlockAtMs : Math.min(mn, a.state.unlockAtMs)), null);

        groups.push({
            mobile: mGroup.mobile,
            holderName: mGroup.holderName,
            mobileState,
            accounts,
            readyAccounts,
            wait30Accounts,
            lockedAccounts,
            todayTotal,
            totalCount: mobileLogsAsc.length,
            latestTimestampMs,
            nextUnlockMs
        });
    }

    return groups;
}

function normalizeMobile(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (digits.length > 10 && digits.startsWith("91")) {
        return digits.slice(-10);
    }
    return digits.slice(0, 10);
}

function toTitleCase(str) {
    return String(str || "")
        .trim()
        .replace(/\s+/g, " ")
        .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function formatINR(num) {
    const n = Number(num) || 0;
    return "\u20B9" + n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (v) => String(v).padStart(2, "0");
    if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
    return `${pad(mins)}:${pad(secs)}`;
}

function formatTimeShort(ts) {
    return new Date(ts).toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true
    });
}

function formatUnlockLabel(unlockAtMs, nowMs) {
    const u = new Date(unlockAtMs);
    const n = new Date(nowMs);
    const sameDay = u.getFullYear() === n.getFullYear()
        && u.getMonth() === n.getMonth()
        && u.getDate() === n.getDate();
    const tomorrow = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1);
    const isTomorrow = u.getFullYear() === tomorrow.getFullYear()
        && u.getMonth() === tomorrow.getMonth()
        && u.getDate() === tomorrow.getDate();
    const timeStr = formatTimeShort(unlockAtMs);
    if (sameDay) return `Today ${timeStr}`;
    if (isTomorrow) return `Tomorrow ${timeStr}`;
    return `${u.toLocaleDateString("en-IN", { day: "2-digit", month: "short" })} ${timeStr}`;
}

function formatDateTimeDisplay(ts) {
    const d = new Date(ts);
    return `${d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" })} &bull; ${formatTimeShort(ts)}`;
}

function toDatetimeLocalValue(ms) {
    const d = new Date(ms);
    const pad = (v) => String(v).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function escapeHtml(text) {
    return String(text || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function isSameCalendarDay(tsA, tsB) {
    const a = new Date(tsA);
    const b = new Date(tsB);
    return a.getFullYear() === b.getFullYear()
        && a.getMonth() === b.getMonth()
        && a.getDate() === b.getDate();
}

// Guard DOM execution for unit testing in Node
if (typeof document !== "undefined") {
    initApp();
}

function initApp() {
    let allLogs = [];
    let savedAccounts = [];
    let activeFilter = "ALL";
    let searchQuery = "";
    let sortMode = "FIXED";
    let lastGridSignature = "";
    let logsFilterMobile = "";
    let cooldownMode = localStorage.getItem(MODE_STORAGE_KEY) === "ROLLING_24H" ? "ROLLING_24H" : "AFTER_SECOND";
    let alertSoundEnabled = localStorage.getItem(SOUND_STORAGE_KEY) !== "false";
    let previousStatuses = new Map();
    let hasInitialLogs = false;
    let hasInitialAccounts = false;
    let pendingOverridePayload = null;

    const toastContainer = document.getElementById("toast-container");
    const DEFAULT_ONE_CLICK_AMT = 4000;
    const manualSection = document.getElementById("quick-log-section");

    document.getElementById("toggle-manual-form-btn")?.addEventListener("click", () => {
        manualSection?.classList.toggle("hidden");
        if (!manualSection?.classList.contains("hidden")) {
            setDateTimeNow();
            mobileInput?.focus();
        }
    });
    document.getElementById("close-manual-form-btn")?.addEventListener("click", () => {
        manualSection?.classList.add("hidden");
    });

    // Form Elements
    const mobileInput = document.getElementById("input-mobile");
    const bankIdInput = document.getElementById("input-bank-id");
    const accountNameInput = document.getElementById("input-account-name");
    const accountIdInput = document.getElementById("input-account-id");
    const bankTriggerBtn = document.getElementById("bank-picker-trigger");
    const bankPopover = document.getElementById("bank-picker-popover");
    const bankSearchInput = document.getElementById("bank-picker-search");
    const bankListEl = document.getElementById("bank-picker-list");
    const formBankLogoSlot = document.getElementById("form-bank-logo-slot");
    const formBankLabel = document.getElementById("form-bank-label");

    const nameInput = document.getElementById("input-name");
    const amountInput = document.getElementById("input-amount");
    const appSelect = document.getElementById("input-app");
    const datetimeInput = document.getElementById("input-datetime");
    const autosaveCheckbox = document.getElementById("input-autosave-account");
    const noteInput = document.getElementById("input-note");
    const logForm = document.getElementById("upi-log-form");
    const liveBanner = document.getElementById("live-eligibility-banner");
    const knownMobilesList = document.getElementById("known-mobiles-list");

    const trackerGrid = document.getElementById("mobile-tracker-grid");
    const logsTableBody = document.getElementById("logs-table-body");
    const logsCountLabel = document.getElementById("logs-count-label");
    const logsFilterChip = document.getElementById("logs-mobile-filter-chip");
    const logsFilterText = document.getElementById("logs-filter-text");

    const searchInput = document.getElementById("search-mobile-input");
    const sortSelect = document.getElementById("sort-select");

    const accountModal = document.getElementById("account-modal");
    const accBankSelect = document.getElementById("acc-bank-select");
    const accBankLogoPreview = document.getElementById("acc-bank-logo-preview");
    const editModal = document.getElementById("edit-modal");
    const editBankSelect = document.getElementById("edit-bank-select");
    const editBankLogoPreview = document.getElementById("edit-bank-logo-preview");
    const overrideModal = document.getElementById("override-modal");
    const overrideMsg = document.getElementById("override-message");

    // Theme & Global Settings Sync (Sidebar Hover/Expand/Contract + Accent controlled by Settings page)
    const isDarkInit = document.documentElement.classList.contains("dark");
    const themeIconEl = document.getElementById("theme-icon");
    const themeLabelEl = document.getElementById("theme-label");
    if (themeIconEl) themeIconEl.textContent = isDarkInit ? "light_mode" : "dark_mode";
    if (themeLabelEl) themeLabelEl.textContent = isDarkInit ? "Light Mode" : "Dark Mode";

    const userName = (window.authGet && window.authGet("username")) || "Admin";
    onSnapshot(doc(db, "app_settings", "global"), (snap) => {
        if (!snap.exists()) return;
        const data = snap.data() || {};
        if (data.sidebar_mode && typeof window.applySidebarMode === "function") {
            window.applySidebarMode(data.sidebar_mode);
        }
        if (data.biz_accent_auto_daily !== undefined) {
            localStorage.setItem("biz_accent_auto_daily", String(data.biz_accent_auto_daily));
        }
        let accent = data.biz_accent_color || localStorage.getItem("biz_accent_color");
        if (localStorage.getItem("biz_accent_auto_daily") !== "false") {
            const dailySeven = ["#f59e0b", "#3b82f6", "#f43f5e", "#10b981", "#06b6d4", "#7f13ec", "#ec4899"];
            accent = dailySeven[new Date().getDay()] || "#3b82f6";
        }
        if (accent && accent.startsWith("#")) {
            localStorage.setItem("biz_accent_color", accent);
            let dyn = document.getElementById("dynamic-accent-styles");
            if (!dyn) {
                dyn = document.createElement("style");
                dyn.id = "dynamic-accent-styles";
                document.head.appendChild(dyn);
            }
            dyn.innerHTML = `
                :root { --color-primary: ${accent} !important; --accent-color: ${accent} !important; }
                .text-primary { color: ${accent} !important; }
                .bg-primary { background-color: ${accent} !important; }
                .border-primary { border-color: ${accent} !important; }
                .bg-primary\\/5 { background-color: ${accent}0d !important; }
                .bg-primary\\/10 { background-color: ${accent}1a !important; }
            `;
        }
    });

    const logoutBtn = document.getElementById("logout-btn");
    if (logoutBtn && window.handleLogout) {
        logoutBtn.addEventListener("click", window.handleLogout);
    }

    const selectableBanks = BANK_CATALOG.filter((b) => b.id !== "other");
    function populateBankSelect(selectEl) {
        if (!selectEl) return;
        selectEl.innerHTML = selectableBanks
            .map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`)
            .join("");
    }
    populateBankSelect(accBankSelect);
    populateBankSelect(editBankSelect);

    function syncSelectBankLogo(selectEl, previewEl) {
        if (!selectEl || !previewEl) return;
        previewEl.innerHTML = renderBankLogoHtml(selectEl.value || "sbi", "w-9 h-9", "rounded-xl");
    }
    accBankSelect?.addEventListener("change", () => syncSelectBankLogo(accBankSelect, accBankLogoPreview));
    editBankSelect?.addEventListener("change", () => syncSelectBankLogo(editBankSelect, editBankLogoPreview));

    function setFormSelectedBank(bankIdOrName) {
        const info = resolveBankInfo(bankIdOrName || "sbi");
        if (bankIdInput) bankIdInput.value = info.bankId || "";
        if (accountNameInput) accountNameInput.value = info.bankName;
        if (formBankLabel) formBankLabel.textContent = info.bankName;
        if (formBankLogoSlot) {
            formBankLogoSlot.innerHTML = renderBankLogoHtml(info.bankId || info.bankName, "w-6 h-6", "rounded-lg");
        }
    }
    setFormSelectedBank("sbi");

    function renderBankPopoverList(query = "") {
        if (!bankListEl) return;
        const q = query.trim().toLowerCase();
        const items = selectableBanks.filter((b) => {
            if (!q) return true;
            return b.name.toLowerCase().includes(q)
                || b.short.toLowerCase().includes(q)
                || (Array.isArray(b.aliases) && b.aliases.some((a) => a.includes(q)));
        });
        if (items.length === 0) {
            bankListEl.innerHTML = `<div class="p-3 text-center text-xs text-slate-400">No bank matched</div>`;
            return;
        }
        const currentId = bankIdInput?.value || "";
        bankListEl.innerHTML = items.map((b) => {
            const active = b.id === currentId;
            return `
                <button type="button" class="bank-opt-btn w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-xl text-left text-xs transition-colors ${
                    active
                        ? "bg-emerald-500/15 text-emerald-400 font-bold border border-emerald-500/30"
                        : "hover:bg-slate-100 dark:hover:bg-slate-800/80 text-slate-800 dark:text-slate-200 font-medium"
                }" data-bank-id="${b.id}">
                    ${renderBankLogoHtml(b.id, "w-7 h-7", "rounded-lg")}
                    <span class="flex-1 truncate">${escapeHtml(b.name)}</span>
                    <span class="text-[10px] font-mono text-slate-400">${escapeHtml(b.short)}</span>
                </button>
            `;
        }).join("");
    }

    bankTriggerBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        const willOpen = bankPopover?.classList.contains("hidden");
        if (willOpen) {
            if (bankSearchInput) bankSearchInput.value = "";
            renderBankPopoverList("");
            bankPopover.classList.remove("hidden");
            setTimeout(() => bankSearchInput?.focus(), 30);
        } else {
            bankPopover?.classList.add("hidden");
        }
    });

    bankSearchInput?.addEventListener("input", () => {
        renderBankPopoverList(bankSearchInput.value || "");
    });

    bankListEl?.addEventListener("click", (e) => {
        const btn = e.target.closest(".bank-opt-btn");
        if (!btn) return;
        if (accountIdInput) accountIdInput.value = "";
        setFormSelectedBank(btn.dataset.bankId);
        bankPopover?.classList.add("hidden");
        renderDynamicTimers();
    });

    document.addEventListener("click", (e) => {
        if (bankPopover && !bankPopover.classList.contains("hidden")) {
            if (!bankPopover.contains(e.target) && !bankTriggerBtn?.contains(e.target)) {
                bankPopover.classList.add("hidden");
            }
        }
    });

    const setDateTimeNow = () => {
        if (datetimeInput) datetimeInput.value = toDatetimeLocalValue(Date.now());
    };
    setDateTimeNow();

    function syncHeaderControls() {
        document.querySelectorAll(".rule-mode-btn").forEach((btn) => {
            const active = btn.dataset.mode === cooldownMode;
            btn.className = `rule-mode-btn px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-all ${
                active
                    ? "bg-emerald-500 text-white shadow-sm"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            }`;
        });

        const sIcon = document.getElementById("sound-icon");
        const sLabel = document.getElementById("sound-label");
        const sBtn = document.getElementById("sound-toggle-btn");
        if (sIcon && sLabel && sBtn) {
            sIcon.textContent = alertSoundEnabled ? "notifications_active" : "notifications_off";
            sLabel.textContent = alertSoundEnabled ? "Alert ON" : "Alert OFF";
            sBtn.classList.toggle("text-emerald-500", alertSoundEnabled);
        }
    }
    syncHeaderControls();

    document.querySelectorAll(".rule-mode-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            cooldownMode = btn.dataset.mode === "ROLLING_24H" ? "ROLLING_24H" : "AFTER_SECOND";
            localStorage.setItem(MODE_STORAGE_KEY, cooldownMode);
            syncHeaderControls();
            renderAll();
        });
    });

    document.getElementById("sound-toggle-btn")?.addEventListener("click", () => {
        alertSoundEnabled = !alertSoundEnabled;
        localStorage.setItem(SOUND_STORAGE_KEY, String(alertSoundEnabled));
        syncHeaderControls();
        if (alertSoundEnabled) playUnlockChime();
    });

    function playUnlockChime() {
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const ctx = new AudioCtx();
            const now = ctx.currentTime;
            [587.33, 880].forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = "sine";
                osc.frequency.setValueAtTime(freq, now + idx * 0.11);
                gain.gain.setValueAtTime(0.08, now + idx * 0.11);
                gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.25);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + idx * 0.11);
                osc.stop(now + idx * 0.11 + 0.26);
            });
        } catch (e) {}
    }

    function showToast(title, subtitle, tone = "emerald", undoDocId = null) {
        const container = toastContainer;
        if (!container) return;
        const borderTone = tone === "amber" ? "border-amber-500/50" : tone === "rose" ? "border-rose-500/50" : "border-emerald-500/50";
        const iconTone = tone === "amber" ? "text-amber-400" : tone === "rose" ? "text-rose-400" : "text-emerald-400";
        const el = document.createElement("div");
        el.className = `pointer-events-auto glass-card rounded-xl p-3 border ${borderTone} shadow-xl flex items-start gap-2.5 transition-all duration-300`;
        el.innerHTML = `
            <span class="material-symbols-outlined text-[18px] ${iconTone} mt-0.5">notifications_active</span>
            <div class="min-w-0 flex-1">
                <div class="text-xs font-bold text-slate-900 dark:text-white">${escapeHtml(title)}</div>
                <div class="text-[11px] text-slate-500 dark:text-slate-300 mt-0.5">${escapeHtml(subtitle)}</div>
            </div>
            ${undoDocId ? `<button type="button" class="toast-undo-btn px-2 py-1 rounded-lg text-[11px] font-bold bg-rose-500/15 text-rose-400 hover:bg-rose-500/25 shrink-0" data-undo-id="${escapeHtml(undoDocId)}">Undo</button>` : ""}
        `;
        if (undoDocId) {
            el.querySelector(".toast-undo-btn")?.addEventListener("click", async () => {
                try {
                    await deleteDoc(doc(db, LOGS_COLLECTION, undoDocId));
                    el.remove();
                    showToast("Undone", "Last 1-click entry removed", "amber");
                } catch (err) {
                    showToast("Undo Failed", err.message || "Error removing entry", "rose");
                }
            });
        }
        container.appendChild(el);
        setTimeout(() => {
            el.style.opacity = "0";
            el.style.transform = "translateY(-8px)";
            setTimeout(() => el.remove(), 300);
        }, undoDocId ? 6500 : 4200);
    }

    function checkUnlockTransitions(groups) {
        if (!hasInitialLogs) {
            groups.forEach((g) => g.accounts.forEach((a) => previousStatuses.set(`${g.mobile}::${a.key}`, a.state.status)));
            return;
        }
        let unlockedAny = false;
        const nextMap = new Map();
        for (const g of groups) {
            for (const a of g.accounts) {
                const mapKey = `${g.mobile}::${a.key}`;
                const prev = previousStatuses.get(mapKey);
                nextMap.set(mapKey, a.state.status);
                if (prev && !prev.startsWith("READY") && a.state.isReady) {
                    unlockedAny = true;
                    const slotText = a.state.status === "READY_SECOND"
                        ? "2nd Payment Ready (30m wait done!)"
                        : "24h Cooldown Complete (0/2 Ready!)";
                    showToast(`Unlocked: ${a.bankShort || a.accountName} (${g.mobile})`, slotText, "emerald");
                }
            }
        }
        previousStatuses = nextMap;
        if (unlockedAny && alertSoundEnabled) {
            playUnlockChime();
        }
    }

    function syncKnownMobilesList(groups) {
        if (knownMobilesList) {
            knownMobilesList.innerHTML = groups
                .map((g) => `<option value="${g.mobile}">${escapeHtml(g.holderName || `${g.accounts.length} bank(s)`)}</option>`)
                .join("");
        }
    }

    function renderLiveEligibility(groups) {
        if (!liveBanner || !mobileInput) return;
        const mob = normalizeMobile(mobileInput.value);
        const info = resolveBankInfo(bankIdInput?.value || accountNameInput?.value);
        const bankKey = getCanonicalBankKey(info.bankId, info.bankName);
        if (mob.length !== 10) {
            liveBanner.classList.add("hidden");
            return;
        }

        const nowMs = Date.now();
        const group = groups.find((g) => g.mobile === mob);
        if (group && group.holderName && nameInput && !nameInput.value.trim()) {
            nameInput.placeholder = `Saved: ${group.holderName}`;
        }

        liveBanner.classList.remove("hidden");

        const mobileLogs = group ? allLogs.filter((l) => normalizeMobile(l.mobile) === mob) : [];
        const state = computeMobileCycleState(mobileLogs, cooldownMode, nowMs, bankKey);

        const altReady = (group?.accounts || []).filter((a) => a.key !== bankKey && a.state.isReady);
        const altHtml = altReady.length > 0
            ? `<div class="text-[11px] text-emerald-400 font-semibold mt-0.5">Different bank (No 30m wait): ${altReady.map((a) => `<button type="button" class="underline hover:text-emerald-300 banner-switch-acc" data-mobile="${mob}" data-account-id="${escapeHtml(a.savedId || "")}" data-bank-id="${escapeHtml(a.bankId || "")}" data-account-name="${escapeHtml(a.accountName)}" data-holder="${escapeHtml(a.holderName || group?.holderName || "")}" data-app="${escapeHtml(a.app || "PhonePe")}">${escapeHtml(a.bankShort || a.accountName)}</button>`).join(", ")}</div>`
            : "";

        const bankBadge = renderBankLogoHtml(info.bankId || info.bankName, "w-6 h-6", "rounded-lg");
        if (state.status === "READY_FIRST") {
            liveBanner.className = "rounded-xl p-3 border border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 text-xs flex flex-wrap items-center justify-between gap-2";
            liveBanner.innerHTML = `
                <div class="flex items-center gap-2.5">
                    ${bankBadge}
                    <div>
                        <div class="font-semibold">Mobile <strong class="font-mono">${mob}</strong> (0/2 used) &bull; <strong>${escapeHtml(info.bankName)}</strong> &mdash; READY FOR #1.</div>
                        ${altHtml}
                    </div>
                </div>
                <span class="font-bold uppercase tracking-wider text-[11px] px-2 py-0.5 rounded-lg bg-emerald-500/20 text-emerald-500">0/2 Used</span>
            `;
        } else if (state.status === "WAIT_30M") {
            liveBanner.className = "rounded-xl p-3 border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs flex flex-wrap items-center justify-between gap-2";
            liveBanner.innerHTML = `
                <div class="flex items-center gap-2.5">
                    ${bankBadge}
                    <div>
                        <div class="font-semibold"><strong>${escapeHtml(info.bankName)}</strong> on ${mob} (1/2 used) &mdash; Wait 30 min (same bank). Ready at <strong>${formatUnlockLabel(state.unlockAtMs, nowMs)}</strong>.</div>
                        ${altHtml}
                    </div>
                </div>
                <span class="font-mono font-bold text-sm text-amber-500 tabular-nums">${formatCountdown(state.remainingMs)} left</span>
            `;
        } else if (state.status === "READY_SECOND") {
            liveBanner.className = "rounded-xl p-3 border border-teal-500/40 bg-teal-500/10 text-teal-700 dark:text-teal-300 text-xs flex flex-wrap items-center justify-between gap-2";
            liveBanner.innerHTML = `
                <div class="flex items-center gap-2.5">
                    ${bankBadge}
                    <div>
                        <div class="font-semibold"><strong>${escapeHtml(info.bankName)}</strong> on ${mob} &mdash; ${state.isDifferentBankInstant ? "INSTANT 2ND PAYMENT (No 30m wait!)" : "30m wait over &mdash; 2nd Ready!"} After this, mobile locks 24h.</div>
                        ${altHtml}
                    </div>
                </div>
                <span class="font-bold uppercase tracking-wider text-[11px] px-2 py-0.5 rounded-lg bg-teal-500/20 text-teal-400">1/2 Used</span>
            `;
        } else {
            liveBanner.className = "rounded-xl p-3 border border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs flex flex-wrap items-center justify-between gap-2";
            liveBanner.innerHTML = `
                <div class="flex items-center gap-2.5">
                    ${bankBadge}
                    <div>
                        <div class="font-semibold">Mobile <strong class="font-mono">${mob}</strong> &mdash; 24H LOCKED (2/2 limit full across mobile). Unlocks at <strong>${formatUnlockLabel(state.unlockAtMs, nowMs)}</strong>.</div>
                    </div>
                </div>
                <span class="font-mono font-bold text-sm text-rose-500 tabular-nums">${formatCountdown(state.remainingMs)} left</span>
            `;
        }
    }

    function renderKPIs(groups, nowMs) {
        const readyMobs = groups.filter((g) => g.readyAccounts > 0);
        const wait30Mobs = groups.filter((g) => g.mobileState.mobileStatus === "ONE_USED" && g.readyAccounts === 0);
        const lockedMobs = groups.filter((g) => g.mobileState.status === "LOCKED_24H")
            .sort((a, b) => a.mobileState.remainingMs - b.mobileState.remainingMs);

        const nextWait30Ms = groups
            .filter((g) => g.mobileState.status === "WAIT_30M" && g.mobileState.remainingMs > 0)
            .sort((a, b) => a.mobileState.remainingMs - b.mobileState.remainingMs)[0]?.mobileState.remainingMs;

        const readyBankTotal = groups.reduce((s, g) => s + g.readyAccounts, 0);
        const waitBankTotal = groups.reduce((s, g) => s + g.wait30Accounts, 0);

        const todayLogs = allLogs.filter((l) => isSameCalendarDay(Number(l.timestampMs), nowMs));
        const todayVol = todayLogs.reduce((acc, l) => acc + (Number(l.amount) || 0), 0);
        const totalBanks = groups.reduce((s, g) => s + g.accounts.length, 0);

        const totMobEl = document.getElementById("kpi-total-mobiles");
        const totBankSubEl = document.getElementById("kpi-total-banks-sub");
        if (totMobEl) totMobEl.textContent = String(groups.length);
        if (totBankSubEl) totBankSubEl.textContent = `${totalBanks} banks saved`;

        document.getElementById("kpi-ready-count").textContent = String(readyMobs.length);
        document.getElementById("kpi-ready-sub").textContent = `${readyBankTotal} bank options ready`;

        document.getElementById("kpi-wait30-count").textContent = String(waitBankTotal);
        document.getElementById("kpi-wait30-sub").textContent = nextWait30Ms ? `Next in ${formatCountdown(nextWait30Ms)}` : "No 30m wait";

        document.getElementById("kpi-locked-count").textContent = String(lockedMobs.length);
        document.getElementById("kpi-locked-sub").textContent = lockedMobs.length > 0 ? `Next in ${formatCountdown(lockedMobs[0].mobileState.remainingMs)}` : "None 24h locked";

        document.getElementById("kpi-today-volume").textContent = formatINR(todayVol);
        document.getElementById("kpi-today-txns").textContent = `${todayLogs.length} txns • ${groups.length} mobiles`;

        const counts = {
            ALL: groups.length,
            READY: readyMobs.length,
            WAIT_30M: wait30Mobs.length || waitBankTotal,
            LOCKED_24H: lockedMobs.length
        };
        document.querySelectorAll(".filter-tab-btn").forEach((btn) => {
            const key = btn.dataset.filter;
            const span = btn.querySelector(".tab-count");
            if (span) span.textContent = String(counts[key] ?? 0);
            const active = key === activeFilter;
            btn.className = `filter-tab-btn px-1.5 sm:px-3 py-1 sm:py-1.5 rounded-lg sm:rounded-xl text-[10px] sm:text-xs font-bold transition-all whitespace-nowrap text-center ${
                active
                    ? "bg-emerald-500 text-white shadow-md shadow-emerald-500/20"
                    : "bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            }`;
        });
    }

    function renderMobileCards(groups, nowMs) {
        if (!trackerGrid) return;
        const q = searchQuery.trim().toLowerCase();

        let filtered = groups.filter((g) => {
            if (activeFilter === "READY" && g.readyAccounts === 0) return false;
            if (activeFilter === "WAIT_30M" && g.wait30Accounts === 0) return false;
            if (activeFilter === "LOCKED_24H" && g.mobileState.status !== "LOCKED_24H") return false;
            if (q) {
                const hay = `${g.mobile} ${g.holderName} ${g.accounts.map((a) => `${a.accountName} ${a.bankShort} ${a.app}`).join(" ")}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        filtered.sort((a, b) => {
            if (sortMode === "FIXED") {
                return a.mobile.localeCompare(b.mobile);
            }
            if (sortMode === "RECENT_TXN") return b.latestTimestampMs - a.latestTimestampMs;
            if (sortMode === "UNLOCK_SOONEST") {
                const ua = a.readyAccounts > 0 ? 0 : (a.nextUnlockMs || Number.MAX_SAFE_INTEGER);
                const ub = b.readyAccounts > 0 ? 0 : (b.nextUnlockMs || Number.MAX_SAFE_INTEGER);
                if (ua !== ub) return ua - ub;
                return a.mobile.localeCompare(b.mobile);
            }
            if ((b.readyAccounts > 0) !== (a.readyAccounts > 0)) {
                return b.readyAccounts > 0 ? 1 : -1;
            }
            if (a.mobileState.usedCount !== b.mobileState.usedCount) {
                return a.mobileState.usedCount - b.mobileState.usedCount;
            }
            const ua = a.nextUnlockMs || 0;
            const ub = b.nextUnlockMs || 0;
            if (ua !== ub) return ua - ub;
            return a.mobile.localeCompare(b.mobile);
        });

        // Build structure+status signature so 1s timer ticks update countdowns in-place without rebuilding cards
        const nextSignature = filtered.map((g) =>
            `${g.mobile}:${g.mobileState.status}:${g.mobileState.usedCount}:${g.totalCount}:${g.todayTotal}:${g.holderName}|`
            + g.accounts.map((a) => `${a.key}:${a.savedId || ""}:${a.state.status}:${a.app}`).join(",")
        ).join("||");

        if (filtered.length > 0 && nextSignature === lastGridSignature) {
            trackerGrid.querySelectorAll("[data-unlock-at]").forEach((el) => {
                const unlockAt = Number(el.dataset.unlockAt || 0);
                if (unlockAt > 0) el.textContent = formatCountdown(Math.max(0, unlockAt - nowMs));
            });
            trackerGrid.querySelectorAll("[data-bar-start][data-bar-end]").forEach((bar) => {
                const startMs = Number(bar.dataset.barStart || 0);
                const endMs = Number(bar.dataset.barEnd || 0);
                if (endMs > startMs) {
                    const pct = Math.min(100, Math.max(4, Math.round(((nowMs - startMs) / (endMs - startMs)) * 100)));
                    bar.style.width = `${pct}%`;
                }
            });
            return;
        }
        lastGridSignature = nextSignature;

        if (filtered.length === 0) {
            trackerGrid.innerHTML = `
                <div class="col-span-full py-10 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700">
                    <span class="material-symbols-outlined text-3xl text-slate-400">account_balance</span>
                    <p class="text-sm font-semibold text-slate-600 dark:text-slate-300 mt-1">No mobile numbers or saved banks found</p>
                    <p class="text-xs text-slate-400 mt-0.5">Click &ldquo;+ Save Bank&rdquo; above to save your mobile numbers &amp; banks once.</p>
                </div>
            `;
            return;
        }

        trackerGrid.innerHTML = filtered.map((group) => {
            const ms = group.mobileState;
            const mSlots = ms.cyclePayments || [];
            const slot1 = mSlots[0] || null;
            const slot2 = mSlots[1] || null;

            let topStatusPill = "";
            let mobileLockBanner = "";
            if (ms.status === "LOCKED_24H") {
                topStatusPill = `<span class="px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-bold uppercase tracking-wider bg-rose-500/15 text-rose-500 border border-rose-500/30 whitespace-nowrap"><span class="sm:hidden">2/2 Locked</span><span class="hidden sm:inline">2/2 Done &bull; 24h Locked</span></span>`;
                mobileLockBanner = `
                    <div class="rounded-xl px-2.5 sm:px-3 py-1.5 sm:py-2 bg-rose-500/10 border border-rose-500/35 flex items-center justify-between gap-2 text-[11px] sm:text-xs flex-nowrap">
                        <span class="font-semibold text-rose-400 flex items-center gap-1.5 min-w-0 truncate">
                            <span class="material-symbols-outlined text-[15px] sm:text-[16px] shrink-0">lock_clock</span>
                            <span class="truncate"><span class="hidden sm:inline">Mobile 2/2 limit done &bull; </span>Unlocks ${formatUnlockLabel(ms.unlockAtMs, nowMs)}</span>
                        </span>
                        <span class="font-mono font-extrabold text-xs sm:text-sm text-rose-500 tabular-nums shrink-0" data-unlock-at="${ms.unlockAtMs}">${formatCountdown(ms.remainingMs)}</span>
                    </div>
                `;
            } else if (ms.usedCount === 1) {
                topStatusPill = `<span class="px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-bold uppercase tracking-wider bg-teal-500/15 text-teal-400 border border-teal-500/30 whitespace-nowrap"><span class="sm:hidden">1/2 Left</span><span class="hidden sm:inline">1/2 Used &bull; 1 Slot Left</span></span>`;
            } else {
                topStatusPill = `<span class="px-2 py-0.5 rounded-full text-[9px] sm:text-[10px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30 whitespace-nowrap"><span class="sm:hidden">0/2 Ready</span><span class="hidden sm:inline">0/2 Ready Now</span></span>`;
            }

            const slotSummaryHtml = `
                <div class="grid grid-cols-2 gap-1.5 text-[10px]">
                    <div class="px-2 py-1 rounded-lg border font-mono truncate ${slot1 ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-300" : "bg-slate-100/70 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-400"}">
                        #1: ${slot1 ? `${escapeHtml(resolveBankInfo(slot1.bankId || slot1.bankName || slot1.accountName).short)} &bull; ${formatTimeShort(slot1.timestampMs)}` : "Open"}
                    </div>
                    <div class="px-2 py-1 rounded-lg border font-mono truncate ${slot2 ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-300" : "bg-slate-100/70 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 text-slate-400"}">
                        #2: ${slot2 ? `${escapeHtml(resolveBankInfo(slot2.bankId || slot2.bankName || slot2.accountName).short)} &bull; ${formatTimeShort(slot2.timestampMs)}` : "Open"}
                    </div>
                </div>
            `;

            const accountsHtml = group.accounts.map((acc) => {
                const st = acc.state;

                let pillHtml = "";
                let timerHtml = "";
                let rowBorder = "border-slate-200 dark:border-slate-800";
                let barColor = "bg-emerald-500";
                let payBtnClass = "bg-emerald-500 hover:bg-emerald-400 text-white";
                let payLabel = "&#9889; Pay #1";

                if (st.status === "READY_FIRST") {
                    rowBorder = "border-emerald-500/35";
                    pillHtml = `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-500">Ready</span>`;
                    timerHtml = `<span class="text-xs font-bold text-emerald-500">Instant Pay #1</span>`;
                    payLabel = "&#9889; Pay #1";
                } else if (st.status === "READY_SECOND") {
                    rowBorder = "border-teal-500/45";
                    barColor = "bg-teal-500";
                    payBtnClass = "bg-teal-500 hover:bg-teal-400 text-white";
                    payLabel = "&#9889; Pay #2";
                    pillHtml = `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-teal-500/15 text-teal-400">${st.isDifferentBankInstant ? "No 30m Wait" : "30m Done"}</span>`;
                    timerHtml = `<span class="text-xs font-bold text-teal-400">${st.isDifferentBankInstant ? "Different Bank &bull; Instant #2!" : "30m Over &bull; Pay #2"}</span>`;
                } else if (st.status === "WAIT_30M") {
                    rowBorder = "border-amber-500/45";
                    barColor = "bg-amber-500";
                    payBtnClass = "bg-slate-200 dark:bg-slate-800 hover:bg-amber-500/20 text-slate-700 dark:text-amber-300";
                    payLabel = "Wait 30m";
                    pillHtml = `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-500">Same Bank Wait</span>`;
                    timerHtml = `<span class="font-mono font-extrabold text-sm text-amber-500 tabular-nums" data-unlock-at="${st.unlockAtMs}">${formatCountdown(st.remainingMs)}</span> <span class="text-[10px] text-slate-400">&rarr; ${formatUnlockLabel(st.unlockAtMs, nowMs)}</span>`;
                } else {
                    rowBorder = "border-rose-500/30 opacity-80";
                    barColor = "bg-rose-500";
                    payBtnClass = "bg-slate-200 dark:bg-slate-800 hover:bg-rose-500/20 text-slate-500 dark:text-rose-300";
                    payLabel = "24h Lock";
                    pillHtml = `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-500">Mobile 2/2 Full</span>`;
                    timerHtml = `<span class="text-[10px] sm:text-[11px] font-semibold text-rose-400">${formatUnlockLabel(st.unlockAtMs, nowMs)}</span>`;
                }

                const manageBtns = acc.savedId
                    ? `
                        <button type="button" class="edit-saved-acc-btn p-1 rounded-md text-slate-400 hover:text-indigo-400 hover:bg-indigo-500/10" title="Edit saved bank" data-id="${escapeHtml(acc.savedId)}">
                            <span class="material-symbols-outlined text-[14px]">edit</span>
                        </button>
                        <button type="button" class="delete-saved-acc-btn p-1 rounded-md text-slate-400 hover:text-rose-400 hover:bg-rose-500/10" title="Remove saved bank" data-id="${escapeHtml(acc.savedId)}" data-name="${escapeHtml(acc.accountName)}">
                            <span class="material-symbols-outlined text-[14px]">delete</span>
                        </button>
                    `
                    : `<button type="button" class="pin-saved-acc-btn px-1.5 py-0.5 rounded text-[10px] font-semibold text-indigo-400 hover:bg-indigo-500/10" data-mobile="${group.mobile}" data-bank-id="${escapeHtml(acc.bankId || "")}" data-account-name="${escapeHtml(acc.accountName)}" data-holder="${escapeHtml(acc.holderName || group.holderName || "")}" data-app="${escapeHtml(acc.app || "PhonePe")}">Pin Save</button>`;

                const bankLogo = renderBankLogoHtml(acc.bankId || acc.accountName, "w-7 h-7 sm:w-9 sm:h-9", "rounded-lg sm:rounded-xl");
                const lastCycleTs = st.cyclePayments?.length ? Number(st.cyclePayments[st.cyclePayments.length - 1].timestampMs) : 0;
                const barWindowAttrs = !st.isReady && st.unlockAtMs && lastCycleTs
                    ? `data-bar-start="${lastCycleTs}" data-bar-end="${st.unlockAtMs}"`
                    : "";

                return `
                    <div class="rounded-xl p-2 sm:p-2.5 bg-slate-100/80 dark:bg-slate-950/75 border ${rowBorder} space-y-1.5">
                        <div class="flex items-center justify-between gap-1.5 flex-nowrap">
                            <div class="min-w-0 flex-1 flex items-center gap-2 overflow-hidden">
                                ${bankLogo}
                                <div class="min-w-0 flex-1">
                                    <div class="flex items-center gap-1 min-w-0">
                                        <span class="sm:hidden text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(acc.bankShort || acc.accountName)}</span>
                                        <span class="hidden sm:inline text-xs font-bold text-slate-900 dark:text-white truncate">${escapeHtml(acc.accountName)}</span>
                                        <span class="text-[9px] sm:text-[10px] px-1 sm:px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-300 font-medium shrink-0">${escapeHtml(acc.app || "UPI")}</span>
                                    </div>
                                    <div class="mt-0.5 truncate text-[10px] sm:text-xs">${timerHtml}</div>
                                </div>
                            </div>
                            <div class="flex items-center gap-1 shrink-0">
                                <span class="hidden sm:inline-flex">${pillHtml}</span>
                                ${manageBtns}
                                <button type="button" class="quick-prefill-btn px-2 sm:px-2.5 py-1 rounded-lg text-[10px] sm:text-[11px] font-bold transition-colors whitespace-nowrap ${payBtnClass}"
                                    data-mobile="${group.mobile}"
                                    data-account-id="${escapeHtml(acc.savedId || "")}"
                                    data-bank-id="${escapeHtml(acc.bankId || "")}"
                                    data-account-name="${escapeHtml(acc.accountName)}"
                                    data-holder="${escapeHtml(acc.holderName || group.holderName || "")}"
                                    data-app="${escapeHtml(acc.app || "PhonePe")}">
                                    ${payLabel}
                                </button>
                            </div>
                        </div>
                        <div class="h-1 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                            <div class="h-full ${barColor} transition-all duration-500" ${barWindowAttrs} style="width: ${Math.max(4, Math.round(st.progressPct))}%"></div>
                        </div>
                    </div>
                `;
            }).join("");

            const headerTheme = ms.status === "LOCKED_24H"
                ? {
                    cardBorder: "border-rose-500/45 shadow-rose-500/10",
                    topStripe: "from-rose-500 via-fuchsia-500 to-indigo-500",
                    headerBg: "from-rose-500/20 via-fuchsia-500/12 to-indigo-500/15 border-rose-500/30",
                    iconBg: "from-rose-500 to-pink-600 shadow-rose-500/35",
                    iconName: "lock_clock"
                }
                : ms.usedCount === 1
                    ? {
                        cardBorder: "border-amber-500/45 shadow-amber-500/10",
                        topStripe: "from-amber-400 via-orange-500 to-teal-400",
                        headerBg: "from-amber-500/20 via-orange-500/12 to-teal-500/15 border-amber-500/30",
                        iconBg: "from-amber-500 to-orange-500 shadow-amber-500/35",
                        iconName: "sim_card"
                    }
                    : {
                        cardBorder: "border-emerald-500/40 shadow-emerald-500/10",
                        topStripe: "from-emerald-400 via-teal-400 to-cyan-400",
                        headerBg: "from-emerald-500/20 via-teal-500/12 to-cyan-500/15 border-emerald-500/30",
                        iconBg: "from-emerald-500 to-teal-600 shadow-emerald-500/35",
                        iconName: "smartphone"
                    };

            return `
                <article class="rounded-xl sm:rounded-2xl overflow-hidden bg-white/95 dark:bg-slate-900/90 border ${headerTheme.cardBorder} shadow-lg flex flex-col">
                    <!-- Top Colourful Gradient Stripe -->
                    <div class="h-1 w-full bg-gradient-to-r ${headerTheme.topStripe}"></div>

                    <!-- Vibrant Colourful Card Header (Overlap-Proof 2-Column Layout) -->
                    <div class="px-2.5 py-2 sm:px-4 sm:py-3 bg-gradient-to-r ${headerTheme.headerBg} border-b flex items-center justify-between gap-2">
                        <div class="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1 overflow-hidden">
                            <div class="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-gradient-to-br ${headerTheme.iconBg} shadow-md flex items-center justify-center text-white shrink-0">
                                <span class="material-symbols-outlined text-[17px] sm:text-[19px]">${headerTheme.iconName}</span>
                            </div>
                            <div class="min-w-0 flex-1 overflow-hidden">
                                <div class="flex items-center gap-1.5 min-w-0">
                                    <button type="button" class="copy-mobile-btn font-mono font-extrabold text-sm sm:text-base tracking-wide text-slate-900 dark:text-white hover:text-cyan-300 transition-colors truncate" data-mobile="${group.mobile}" title="Click to copy mobile">
                                        ${group.mobile}
                                    </button>
                                    <span class="hidden sm:inline material-symbols-outlined text-[13px] text-slate-300/70 shrink-0">content_copy</span>
                                </div>
                                <div class="text-[11px] text-slate-600 dark:text-slate-300/90 truncate mt-0.5 flex items-center gap-1">
                                    <span class="font-semibold truncate">${group.holderName ? escapeHtml(group.holderName) : "Saved Mobile"}</span>
                                    <span class="opacity-50 shrink-0">&bull;</span>
                                    <span class="text-[10px] opacity-80 shrink-0">${group.accounts.length} bank${group.accounts.length === 1 ? "" : "s"}</span>
                                </div>
                            </div>
                        </div>

                        <div class="flex flex-col items-end gap-1 shrink-0">
                            <div class="flex items-center gap-1">
                                ${topStatusPill}
                                <button type="button" class="delete-mobile-btn p-1 rounded-lg text-rose-400 bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/30 transition-colors flex items-center justify-center" data-mobile="${group.mobile}" data-holder="${escapeHtml(group.holderName || "")}" title="Delete this mobile number">
                                    <span class="material-symbols-outlined text-[13px] sm:text-[14px]">delete</span>
                                </button>
                            </div>
                            <div class="flex items-center gap-1">
                                <button type="button" class="filter-history-btn px-2 py-0.5 rounded-lg text-[10px] sm:text-[11px] font-bold text-indigo-300 bg-indigo-500/20 hover:bg-indigo-500/35 border border-indigo-400/30 transition-colors whitespace-nowrap" data-mobile="${group.mobile}">
                                    Logs (${group.totalCount})
                                </button>
                                <span class="font-mono font-bold text-[10px] sm:text-[11px] px-1.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 whitespace-nowrap">
                                    ${formatINR(group.todayTotal)}
                                </span>
                            </div>
                        </div>
                    </div>

                    <!-- Card Body -->
                    <div class="p-2.5 sm:p-3.5 space-y-2 sm:space-y-2.5">
                        ${slotSummaryHtml}
                        ${mobileLockBanner}
                        <div class="space-y-2">
                            ${accountsHtml}
                        </div>
                    </div>
                </article>
            `;
        }).join("");
    }

    function renderLogsTable() {
        if (!logsTableBody) return;
        const rows = allLogs
            .filter((l) => !logsFilterMobile || normalizeMobile(l.mobile) === logsFilterMobile)
            .slice()
            .sort((a, b) => Number(b.timestampMs) - Number(a.timestampMs))
            .slice(0, 100);

        if (logsFilterChip && logsFilterText) {
            if (logsFilterMobile) {
                logsFilterChip.classList.remove("hidden");
                logsFilterText.textContent = logsFilterMobile;
            } else {
                logsFilterChip.classList.add("hidden");
            }
        }
        if (logsCountLabel) {
            logsCountLabel.textContent = `${rows.length}${logsFilterMobile ? " for " + logsFilterMobile : " recent"} entries`;
        }

        if (rows.length === 0) {
            logsTableBody.innerHTML = `<tr><td colspan="7" class="py-6 text-center text-slate-500 dark:text-slate-400">No UPI withdrawal logs found.</td></tr>`;
            return;
        }

        logsTableBody.innerHTML = rows.map((row) => {
            const mob = normalizeMobile(row.mobile);
            const ts = Number(row.timestampMs);
            const datePart = new Date(ts).toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
            const timePart = formatTimeShort(ts);
            const info = resolveBankInfo(row.bankId || row.bankName || row.accountName);
            const bankLogo = renderBankLogoHtml(info.bankId || info.bankName, "w-5 h-5 sm:w-6 sm:h-6", "rounded-md sm:rounded-lg");
            return `
                <tr class="hover:bg-slate-50 dark:hover:bg-slate-900/60 transition-colors">
                    <td class="py-2 px-1.5 sm:py-2.5 sm:px-3 font-mono text-[10px] sm:text-xs text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        <span class="hidden sm:inline">${datePart} &bull; </span><span>${timePart}</span>
                    </td>
                    <td class="py-2 px-1.5 sm:py-2.5 sm:px-3 font-mono font-bold text-[10px] sm:text-xs text-slate-900 dark:text-white whitespace-nowrap">${mob}</td>
                    <td class="py-2 px-1.5 sm:py-2.5 sm:px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        <div class="flex items-center gap-1.5 sm:gap-2">
                            ${bankLogo}
                            <span class="sm:hidden font-bold text-[11px] text-slate-900 dark:text-white">${escapeHtml(info.short || info.bankName)}</span>
                            <span class="hidden sm:inline font-semibold text-slate-900 dark:text-white">${escapeHtml(info.bankName)}</span>
                            ${row.name ? `<span class="hidden md:inline text-[11px] text-slate-400">(${escapeHtml(row.name)})</span>` : ""}
                            ${row.note ? `<span class="hidden lg:inline text-[11px] text-slate-400">&bull; ${escapeHtml(row.note)}</span>` : ""}
                        </div>
                    </td>
                    <td class="hidden md:table-cell py-2.5 px-3 whitespace-nowrap">
                        <span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">${escapeHtml(row.app || "UPI")}</span>
                    </td>
                    <td class="py-2 px-1.5 sm:py-2.5 sm:px-3 text-right font-mono font-bold text-[11px] sm:text-xs text-emerald-500 whitespace-nowrap tabular-nums">${row.amount ? formatINR(row.amount) : "-"}</td>
                    <td class="hidden md:table-cell py-2.5 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">${escapeHtml(row.enteredBy || "Admin")}</td>
                    <td class="py-2 px-1.5 sm:py-2.5 sm:px-3 text-right whitespace-nowrap">
                        <button type="button" class="edit-log-btn p-1 sm:px-2 sm:py-1 rounded-md sm:rounded-lg text-[11px] font-semibold text-indigo-400 hover:bg-indigo-500/15" data-id="${escapeHtml(row.id)}" title="Edit">
                            <span class="sm:hidden material-symbols-outlined text-[14px] align-middle">edit</span>
                            <span class="hidden sm:inline">Edit</span>
                        </button>
                        <button type="button" class="delete-log-btn p-1 sm:px-2 sm:py-1 rounded-md sm:rounded-lg text-[11px] font-semibold text-rose-400 hover:bg-rose-500/15" data-id="${escapeHtml(row.id)}" title="Delete">
                            <span class="sm:hidden material-symbols-outlined text-[14px] align-middle">delete</span>
                            <span class="hidden sm:inline">Delete</span>
                        </button>
                    </td>
                </tr>
            `;
        }).join("");
    }

    function renderDynamicTimers() {
        const nowMs = Date.now();
        const clockEl = document.getElementById("live-clock");
        if (clockEl) {
            clockEl.textContent = new Date(nowMs).toLocaleTimeString("en-IN", {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: true
            });
        }
        const groups = buildMobileGroupsWithAccounts(savedAccounts, allLogs, cooldownMode, nowMs);
        checkUnlockTransitions(groups);
        renderKPIs(groups, nowMs);
        syncKnownMobilesList(groups);
        renderMobileCards(groups, nowMs);
        renderLiveEligibility(groups);
    }

    function renderAll() {
        renderDynamicTimers();
        renderLogsTable();
    }

    function updateSyncBadge() {
        const syncDot = document.getElementById("sync-dot");
        const syncLabel = document.getElementById("sync-label");
        if (syncDot && syncLabel && hasInitialLogs && hasInitialAccounts) {
            syncDot.className = "w-1.5 h-1.5 rounded-full bg-emerald-400";
            syncLabel.textContent = "Live Synced";
        }
    }

    onSnapshot(collection(db, ACCOUNTS_COLLECTION), (snapshot) => {
        const next = [];
        snapshot.forEach((d) => next.push({ id: d.id, ...(d.data() || {}) }));
        savedAccounts = next;
        hasInitialAccounts = true;
        updateSyncBadge();
        renderAll();
    }, (err) => {
        console.error("Saved Banks Firestore error:", err);
    });

    onSnapshot(collection(db, LOGS_COLLECTION), (snapshot) => {
        const next = [];
        snapshot.forEach((d) => {
            const data = d.data() || {};
            if (data.timestampMs) next.push({ id: d.id, ...data });
        });
        allLogs = next;
        renderAll();
        hasInitialLogs = true;
        updateSyncBadge();
    }, (err) => {
        console.error("Logs Firestore error:", err);
    });

    async function saveAccountProfile({ id, mobile, bankId, accountName, holderName, app }) {
        const cleanMob = normalizeMobile(mobile);
        const info = resolveBankInfo(bankId || accountName);
        if (cleanMob.length !== 10 || !info.bankName) return null;

        const existing = savedAccounts.find((a) =>
            (id && a.id === id)
            || (normalizeMobile(a.mobile) === cleanMob && resolveBankInfo(a.bankId || a.bankName || a.accountName).bankName.toLowerCase() === info.bankName.toLowerCase())
        );
        const docId = existing ? existing.id : `acc_${cleanMob}_${info.bankId || Date.now().toString(36)}`;
        await setDoc(doc(db, ACCOUNTS_COLLECTION, docId), {
            mobile: cleanMob,
            bankId: info.bankId,
            bankName: info.bankName,
            accountName: info.bankName,
            holderName: toTitleCase(holderName || existing?.holderName || ""),
            app: app || existing?.app || "PhonePe",
            updatedAtMs: Date.now(),
            ...(existing ? {} : { createdAt: serverTimestamp() })
        }, { merge: true });
        return docId;
    }

    function applyFormPrefill({ mobile, accountId, bankId, accountName, holder, app }) {
        if (mobileInput) mobileInput.value = mobile || "";
        if (accountIdInput) accountIdInput.value = accountId || "";
        setFormSelectedBank(bankId || accountName || "sbi");
        if (nameInput) nameInput.value = holder || "";
        if (appSelect && app && [...appSelect.options].some((o) => o.value === app)) {
            appSelect.value = app;
        }
        setDateTimeNow();
        renderDynamicTimers();
    }

    async function commitWithdrawal(payload) {
        let resolvedAccountId = payload.accountId || "";
        if (payload.autoSaveAccount) {
            const savedId = await saveAccountProfile({
                id: resolvedAccountId,
                mobile: payload.mobile,
                bankId: payload.bankId,
                accountName: payload.accountName,
                holderName: payload.name,
                app: payload.app
            });
            if (savedId) resolvedAccountId = savedId;
        }

        const id = `upi_${payload.timestampMs}_${Math.random().toString(36).slice(2, 7)}`;
        await setDoc(doc(db, LOGS_COLLECTION, id), {
            mobile: payload.mobile,
            accountId: resolvedAccountId,
            bankId: payload.bankId,
            bankName: payload.accountName,
            accountName: payload.accountName,
            name: payload.name,
            amount: payload.amount,
            app: payload.app,
            timestampMs: payload.timestampMs,
            note: payload.note,
            enteredBy: userName,
            createdAt: serverTimestamp(),
            updatedAtMs: Date.now()
        });
        showToast(
            `Logged ${payload.bankShort || payload.accountName}`,
            `${payload.mobile}${payload.amount ? " • " + formatINR(payload.amount) : ""} • Timer started!`,
            "emerald",
            id
        );
        if (amountInput) amountInput.value = "";
        if (noteInput) noteInput.value = "";
        setDateTimeNow();
        renderDynamicTimers();
    }

    async function handleInstantOneClickLog({ mobile, accountId, bankId, accountName, holder, app }) {
        const cleanMob = normalizeMobile(mobile);
        const info = resolveBankInfo(bankId || accountName);
        if (cleanMob.length !== 10) return;

        const nowMs = Date.now();
        const bankKey = getCanonicalBankKey(info.bankId, info.bankName);
        const payload = {
            mobile: cleanMob,
            accountId: accountId || "",
            bankId: info.bankId,
            bankShort: info.short,
            accountName: info.bankName,
            name: toTitleCase(holder || ""),
            amount: DEFAULT_ONE_CLICK_AMT,
            app: app || "PhonePe",
            timestampMs: nowMs,
            note: "",
            autoSaveAccount: Boolean(accountId)
        };

        const mobileLogs = allLogs.filter((l) => normalizeMobile(l.mobile) === cleanMob);
        const st = computeMobileCycleState(mobileLogs, cooldownMode, nowMs, bankKey);

        if (!st.isReady) {
            pendingOverridePayload = payload;
            const waitKind = st.status === "WAIT_30M"
                ? "same-bank 30-minute wait (tip: use another linked bank on this mobile for instant #2!)"
                : "24-hour cooldown (mobile already completed 2/2 payments!)";
            overrideMsg.innerHTML = `<strong class="font-mono">${cleanMob}</strong> &bull; <strong>${escapeHtml(info.bankName)}</strong> is blocked by <strong>${waitKind}</strong> (${formatCountdown(st.remainingMs)} remaining, unlocks at <strong>${formatUnlockLabel(st.unlockAtMs, nowMs)}</strong>). Do you still want to force-log this entry?`;
            overrideModal?.classList.remove("hidden");
            return;
        }

        try {
            await commitWithdrawal(payload);
        } catch (err) {
            console.error(err);
            showToast("Auto-Log Failed", err.message || "Could not log payment", "rose");
        }
    }

    logForm?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const mobile = normalizeMobile(mobileInput?.value);
        const info = resolveBankInfo(bankIdInput?.value || accountNameInput?.value);
        if (mobile.length !== 10) {
            showToast("Invalid Mobile Number", "Please enter a 10-digit mobile number.", "rose");
            mobileInput?.focus();
            return;
        }
        const parsedMs = datetimeInput?.value ? new Date(datetimeInput.value).getTime() : Date.now();
        if (!Number.isFinite(parsedMs)) {
            showToast("Invalid Time", "Please choose a valid payment date/time.", "rose");
            return;
        }

        const payload = {
            mobile,
            accountId: accountIdInput?.value || "",
            bankId: info.bankId,
            bankShort: info.short,
            accountName: info.bankName,
            name: toTitleCase(nameInput?.value || ""),
            amount: Math.max(0, Number(amountInput?.value || 0)),
            app: appSelect?.value || "PhonePe",
            timestampMs: parsedMs,
            note: toTitleCase(noteInput?.value || ""),
            autoSaveAccount: Boolean(autosaveCheckbox?.checked)
        };

        const bankKey = getCanonicalBankKey(info.bankId, info.bankName);
        const mobileLogs = allLogs.filter((l) => normalizeMobile(l.mobile) === mobile);
        const st = computeMobileCycleState(mobileLogs, cooldownMode, parsedMs, bankKey);

        if (!st.isReady) {
            pendingOverridePayload = payload;
            const waitKind = st.status === "WAIT_30M" ? "30-minute wait (same bank)" : "24-hour mobile cooldown (2/2 full)";
            overrideMsg.innerHTML = `<strong class="font-mono">${mobile}</strong> &bull; <strong>${escapeHtml(info.bankName)}</strong> is inside its <strong>${waitKind}</strong> (${formatCountdown(st.remainingMs)} remaining, unlocks at <strong>${formatUnlockLabel(st.unlockAtMs, parsedMs)}</strong>). Do you still want to log this entry?`;
            overrideModal?.classList.remove("hidden");
            return;
        }

        try {
            await commitWithdrawal(payload);
        } catch (err) {
            console.error(err);
            showToast("Save Failed", err.message || "Could not save entry", "rose");
        }
    });

    document.getElementById("override-cancel-btn")?.addEventListener("click", () => {
        pendingOverridePayload = null;
        overrideModal?.classList.add("hidden");
    });

    document.getElementById("override-confirm-btn")?.addEventListener("click", async () => {
        const payload = pendingOverridePayload;
        pendingOverridePayload = null;
        overrideModal?.classList.add("hidden");
        if (!payload) return;
        try {
            await commitWithdrawal(payload);
        } catch (err) {
            showToast("Save Failed", err.message || "Could not save entry", "rose");
        }
    });

    mobileInput?.addEventListener("input", () => {
        const digits = String(mobileInput.value || "").replace(/\D/g, "").slice(0, 10);
        if (mobileInput.value !== digits) mobileInput.value = digits;
        if (accountIdInput) accountIdInput.value = "";
        renderDynamicTimers();
    });

    document.getElementById("set-now-btn")?.addEventListener("click", setDateTimeNow);
    document.getElementById("reset-form-btn")?.addEventListener("click", () => {
        logForm?.reset();
        if (accountIdInput) accountIdInput.value = "";
        setFormSelectedBank("sbi");
        if (nameInput) nameInput.placeholder = "e.g. Satyabhama Naik";
        setDateTimeNow();
        renderDynamicTimers();
    });

    document.querySelectorAll(".quick-amt-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            if (amountInput) {
                amountInput.value = btn.dataset.amt || "";
                amountInput.focus();
            }
        });
    });

    liveBanner?.addEventListener("click", (e) => {
        const btn = e.target.closest(".banner-switch-acc");
        if (!btn) return;
        applyFormPrefill({
            mobile: btn.dataset.mobile,
            accountId: btn.dataset.accountId,
            bankId: btn.dataset.bankId,
            accountName: btn.dataset.accountName,
            holder: btn.dataset.holder,
            app: btn.dataset.app
        });
        amountInput?.focus();
    });

    document.querySelectorAll(".filter-tab-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            activeFilter = btn.dataset.filter || "ALL";
            renderDynamicTimers();
        });
    });

    searchInput?.addEventListener("input", () => {
        searchQuery = searchInput.value || "";
        renderDynamicTimers();
    });

    sortSelect?.addEventListener("change", () => {
        sortMode = sortSelect.value || "READY_THEN_UNLOCK";
        renderDynamicTimers();
    });

    document.getElementById("clear-logs-filter-btn")?.addEventListener("click", () => {
        logsFilterMobile = "";
        renderLogsTable();
    });

    function openAccountModal({ id = "", mobile = "", bankId = "sbi", holderName = "", app = "PhonePe", title = "Save Bank for Mobile" } = {}) {
        document.getElementById("account-modal-title").innerHTML = `<span class="material-symbols-outlined text-[18px] text-indigo-400">account_balance</span> ${escapeHtml(title)}`;
        document.getElementById("acc-edit-id").value = id;
        document.getElementById("acc-mobile").value = mobile;
        if (accBankSelect) {
            const info = resolveBankInfo(bankId || "sbi");
            accBankSelect.value = selectableBanks.some((b) => b.id === info.bankId) ? info.bankId : "sbi";
            syncSelectBankLogo(accBankSelect, accBankLogoPreview);
        }
        document.getElementById("acc-holder").value = holderName;
        document.getElementById("acc-app").value = app;
        accountModal?.classList.remove("hidden");
    }

    document.getElementById("open-add-account-modal-btn")?.addEventListener("click", () => openAccountModal());
    document.getElementById("close-account-modal-btn")?.addEventListener("click", () => accountModal?.classList.add("hidden"));
    document.getElementById("cancel-account-modal-btn")?.addEventListener("click", () => accountModal?.classList.add("hidden"));

    document.getElementById("saved-account-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const mobile = normalizeMobile(document.getElementById("acc-mobile").value);
        const selectedBankId = accBankSelect?.value || "sbi";
        const info = resolveBankInfo(selectedBankId);
        if (mobile.length !== 10) {
            showToast("Invalid Mobile", "10-digit mobile number required.", "rose");
            return;
        }
        try {
            await saveAccountProfile({
                id: document.getElementById("acc-edit-id").value || "",
                mobile,
                bankId: info.bankId,
                accountName: info.bankName,
                holderName: document.getElementById("acc-holder").value,
                app: document.getElementById("acc-app").value
            });
            accountModal?.classList.add("hidden");
            showToast("Bank Saved", `${info.short || info.bankName} (${mobile}) saved!`, "emerald");
        } catch (err) {
            showToast("Save Error", err.message || "Could not save bank", "rose");
        }
    });

    trackerGrid?.addEventListener("click", async (e) => {
        const copyBtn = e.target.closest(".copy-mobile-btn");
        if (copyBtn) {
            const mob = copyBtn.dataset.mobile;
            if (mob && navigator.clipboard) {
                navigator.clipboard.writeText(mob).then(() => {
                    showToast("Copied Mobile", `${mob} copied`, "emerald");
                }).catch(() => {});
            }
            return;
        }

        const addForMobBtn = e.target.closest(".add-acc-for-mobile-btn");
        if (addForMobBtn) {
            openAccountModal({
                mobile: addForMobBtn.dataset.mobile || "",
                holderName: addForMobBtn.dataset.holder || "",
                title: `Add Bank for ${addForMobBtn.dataset.mobile}`
            });
            return;
        }

        const histBtn = e.target.closest(".filter-history-btn");
        if (histBtn) {
            logsFilterMobile = histBtn.dataset.mobile || "";
            renderLogsTable();
            document.getElementById("logs-table-body")?.scrollIntoView({ behavior: "smooth", block: "center" });
            return;
        }

        const delMobBtn = e.target.closest(".delete-mobile-btn");
        if (delMobBtn) {
            const mob = normalizeMobile(delMobBtn.dataset.mobile);
            const holder = delMobBtn.dataset.holder || "";
            if (mob.length !== 10) return;
            const matchingAccs = savedAccounts.filter((a) => normalizeMobile(a.mobile) === mob);
            const matchingLogs = allLogs.filter((l) => normalizeMobile(l.mobile) === mob);
            const label = holder ? `${mob} (${holder})` : mob;
            if (!confirm(`Delete mobile ${label}?\nThis will remove ${matchingAccs.length} saved bank(s) and ${matchingLogs.length} payment log(s).`)) {
                return;
            }
            try {
                await Promise.all([
                    ...matchingAccs.map((a) => deleteDoc(doc(db, ACCOUNTS_COLLECTION, a.id))),
                    ...matchingLogs.map((l) => deleteDoc(doc(db, LOGS_COLLECTION, l.id)))
                ]);
                if (logsFilterMobile === mob) {
                    logsFilterMobile = "";
                    renderLogsTable();
                }
                showToast("Mobile Deleted", `${mob} (${matchingAccs.length} banks, ${matchingLogs.length} logs) removed`, "amber");
            } catch (err) {
                console.error(err);
                showToast("Delete Failed", err.message || "Could not delete mobile", "rose");
            }
            return;
        }

        const prefillBtn = e.target.closest(".quick-prefill-btn");
        if (prefillBtn) {
            await handleInstantOneClickLog({
                mobile: prefillBtn.dataset.mobile,
                accountId: prefillBtn.dataset.accountId,
                bankId: prefillBtn.dataset.bankId,
                accountName: prefillBtn.dataset.accountName,
                holder: prefillBtn.dataset.holder,
                app: prefillBtn.dataset.app
            });
            return;
        }

        const pinBtn = e.target.closest(".pin-saved-acc-btn");
        if (pinBtn) {
            try {
                await saveAccountProfile({
                    mobile: pinBtn.dataset.mobile,
                    bankId: pinBtn.dataset.bankId,
                    accountName: pinBtn.dataset.accountName,
                    holderName: pinBtn.dataset.holder,
                    app: pinBtn.dataset.app
                });
                showToast("Saved", `${pinBtn.dataset.accountName} pinned`, "emerald");
            } catch (err) {
                showToast("Error", err.message || "Could not pin bank", "rose");
            }
            return;
        }

        const editAccBtn = e.target.closest(".edit-saved-acc-btn");
        if (editAccBtn) {
            const acc = savedAccounts.find((a) => a.id === editAccBtn.dataset.id);
            if (!acc) return;
            openAccountModal({
                id: acc.id,
                mobile: acc.mobile,
                bankId: acc.bankId || acc.bankName || acc.accountName,
                holderName: acc.holderName || "",
                app: acc.app || "PhonePe",
                title: "Edit Saved Bank"
            });
            return;
        }

        const delAccBtn = e.target.closest(".delete-saved-acc-btn");
        if (delAccBtn) {
            const id = delAccBtn.dataset.id;
            const accName = delAccBtn.dataset.name || "this bank";
            if (!confirm(`Remove saved bank "${accName}" from quick list?`)) return;
            try {
                await deleteDoc(doc(db, ACCOUNTS_COLLECTION, id));
                showToast("Bank Removed", `${accName} removed`, "amber");
            } catch (err) {
                showToast("Delete Error", err.message || "Could not remove bank", "rose");
            }
        }
    });

    logsTableBody?.addEventListener("click", async (e) => {
        const editBtn = e.target.closest(".edit-log-btn");
        if (editBtn) {
            const id = editBtn.dataset.id;
            const entry = allLogs.find((r) => r.id === id);
            if (!entry) return;
            document.getElementById("edit-doc-id").value = entry.id;
            document.getElementById("edit-mobile").value = normalizeMobile(entry.mobile);
            if (editBankSelect) {
                const info = resolveBankInfo(entry.bankId || entry.bankName || entry.accountName);
                editBankSelect.value = selectableBanks.some((b) => b.id === info.bankId) ? info.bankId : "sbi";
                syncSelectBankLogo(editBankSelect, editBankLogoPreview);
            }
            document.getElementById("edit-amount").value = entry.amount || "";
            document.getElementById("edit-name").value = entry.name || "";
            document.getElementById("edit-app").value = entry.app || "PhonePe";
            document.getElementById("edit-datetime").value = toDatetimeLocalValue(Number(entry.timestampMs));
            document.getElementById("edit-note").value = entry.note || "";
            editModal?.classList.remove("hidden");
            return;
        }

        const delBtn = e.target.closest(".delete-log-btn");
        if (delBtn) {
            const id = delBtn.dataset.id;
            const entry = allLogs.find((r) => r.id === id);
            if (!entry) return;
            if (!confirm(`Delete entry for ${entry.bankName || entry.accountName || "Bank"} (${entry.mobile})?`)) return;
            try {
                await deleteDoc(doc(db, LOGS_COLLECTION, id));
                showToast("Entry Deleted", `${entry.mobile} payment removed`, "amber");
            } catch (err) {
                showToast("Delete Failed", err.message || "Error deleting record", "rose");
            }
        }
    });

    document.getElementById("close-edit-modal-btn")?.addEventListener("click", () => editModal?.classList.add("hidden"));
    document.getElementById("cancel-edit-btn")?.addEventListener("click", () => editModal?.classList.add("hidden"));

    document.getElementById("edit-log-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const id = document.getElementById("edit-doc-id").value;
        const mobile = normalizeMobile(document.getElementById("edit-mobile").value);
        const info = resolveBankInfo(editBankSelect?.value || "sbi");
        const ts = new Date(document.getElementById("edit-datetime").value).getTime();
        if (!id || mobile.length !== 10 || !Number.isFinite(ts)) {
            showToast("Invalid Data", "Check mobile and time.", "rose");
            return;
        }
        try {
            await setDoc(doc(db, LOGS_COLLECTION, id), {
                mobile,
                bankId: info.bankId,
                bankName: info.bankName,
                accountName: info.bankName,
                name: toTitleCase(document.getElementById("edit-name").value),
                amount: Math.max(0, Number(document.getElementById("edit-amount").value || 0)),
                app: document.getElementById("edit-app").value || "PhonePe",
                timestampMs: ts,
                note: toTitleCase(document.getElementById("edit-note").value),
                updatedAtMs: Date.now()
            }, { merge: true });
            editModal?.classList.add("hidden");
            showToast("Entry Updated", `${info.short || info.bankName} (${mobile}) updated`, "emerald");
        } catch (err) {
            showToast("Update Failed", err.message || "Could not update entry", "rose");
        }
    });

    setInterval(renderDynamicTimers, 1000);
}
