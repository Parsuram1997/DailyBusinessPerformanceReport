import {
    db,
    doc,
    setDoc,
    serverTimestamp,
    collection,
    onSnapshot
} from "./firebase-config.js";
import { deleteDoc } from "https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore.js";

export const WAIT_30M_MS = 30 * 60 * 1000;
export const LOCK_24H_MS = 24 * 60 * 60 * 1000;
const COLLECTION_NAME = "upi_cash_withdrawals";
const MODE_STORAGE_KEY = "upi_cash_cooldown_mode";
const SOUND_STORAGE_KEY = "upi_cash_alert_sound";

/**
 * Pure cooldown state evaluator for a single 10-digit mobile number.
 * Expects paymentsAsc sorted chronologically (oldest -> newest).
 */
export function computeMobileCycleState(paymentsAsc, mode = "AFTER_SECOND", nowMs = Date.now()) {
    const valid = (Array.isArray(paymentsAsc) ? paymentsAsc : [])
        .filter((p) => p && Number.isFinite(Number(p.timestampMs)))
        .slice()
        .sort((a, b) => Number(a.timestampMs) - Number(b.timestampMs));

    let cycle = [];
    for (const p of valid) {
        const ts = Number(p.timestampMs);
        // Ignore future-dated timestamps only for prior expired cycles; keep them in cycle if active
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

    // Drop completed cycles whose cooldown already finished at nowMs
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

    if (cycle.length === 0) {
        return {
            status: "READY_FIRST",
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

    if (cycle.length === 1) {
        const firstTs = Number(cycle[0].timestampMs);
        const unlockAtMs = firstTs + WAIT_30M_MS;
        if (nowMs < unlockAtMs) {
            const elapsed = Math.max(0, nowMs - firstTs);
            return {
                status: "WAIT_30M",
                isReady: false,
                usedCount: 1,
                maxCount: 2,
                remainingMs: unlockAtMs - nowMs,
                unlockAtMs,
                progressPct: Math.min(100, Math.max(0, (elapsed / WAIT_30M_MS) * 100)),
                cyclePayments: cycle,
                allPayments: valid
            };
        }
        return {
            status: "READY_SECOND",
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

    const firstTs = Number(cycle[0].timestampMs);
    const lastTs = Number(cycle[cycle.length - 1].timestampMs);
    const unlockAtMs = mode === "ROLLING_24H"
        ? Math.max(firstTs + LOCK_24H_MS, lastTs)
        : lastTs + LOCK_24H_MS;
    const totalWindow = Math.max(1, unlockAtMs - lastTs);
    const elapsed = Math.max(0, nowMs - lastTs);

    return {
        status: "LOCKED_24H",
        isReady: false,
        usedCount: Math.min(2, cycle.length),
        maxCount: 2,
        remainingMs: Math.max(0, unlockAtMs - nowMs),
        unlockAtMs,
        progressPct: Math.min(100, Math.max(0, (elapsed / totalWindow) * 100)),
        cyclePayments: cycle,
        allPayments: valid
    };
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

// Guard DOM execution when imported inside unit tests in Node
if (typeof document !== "undefined") {
    initApp();
}

function initApp() {
    // State
    let allLogs = [];
    let activeFilter = "ALL";
    let searchQuery = "";
    let sortMode = "READY_THEN_UNLOCK";
    let logsFilterMobile = "";
    let cooldownMode = localStorage.getItem(MODE_STORAGE_KEY) === "ROLLING_24H" ? "ROLLING_24H" : "AFTER_SECOND";
    let alertSoundEnabled = localStorage.getItem(SOUND_STORAGE_KEY) !== "false";
    let previousStatuses = new Map();
    let hasInitialSnapshot = false;
    let pendingOverridePayload = null;

    // Elements
    const mobileInput = document.getElementById("input-mobile");
    const nameInput = document.getElementById("input-name");
    const amountInput = document.getElementById("input-amount");
    const appSelect = document.getElementById("input-app");
    const datetimeInput = document.getElementById("input-datetime");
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

    const overrideModal = document.getElementById("override-modal");
    const overrideMsg = document.getElementById("override-message");
    const editModal = document.getElementById("edit-modal");

    // Logged-in Admin badge & Logout
    const userName = (window.authGet && window.authGet("username")) || "Admin";
    const avatarEl = document.getElementById("sidebar-user-avatar");
    const nameEl = document.getElementById("sidebar-user-name");
    if (avatarEl) avatarEl.textContent = userName.charAt(0).toUpperCase();
    if (nameEl) nameEl.textContent = userName;

    const logoutBtn = document.getElementById("logout-btn");
    if (logoutBtn && window.handleLogout) {
        logoutBtn.addEventListener("click", window.handleLogout);
    }

    // Set default datetime to now
    const setDateTimeNow = () => {
        if (datetimeInput) datetimeInput.value = toDatetimeLocalValue(Date.now());
    };
    setDateTimeNow();

    // Sync rule mode UI & sound UI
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

    function showToast(title, subtitle, tone = "emerald") {
        const container = document.getElementById("toast-container");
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
        `;
        container.appendChild(el);
        setTimeout(() => {
            el.style.opacity = "0";
            el.style.transform = "translateY(-8px)";
            setTimeout(() => el.remove(), 300);
        }, 4200);
    }

    // Group logs by normalized 10-digit mobile
    function buildMobileSummaries(nowMs = Date.now()) {
        const grouped = new Map();
        for (const item of allLogs) {
            const mob = normalizeMobile(item.mobile);
            if (!mob) continue;
            if (!grouped.has(mob)) grouped.set(mob, []);
            grouped.get(mob).push(item);
        }

        const list = [];
        for (const [mobile, records] of grouped.entries()) {
            const sortedAsc = records.slice().sort((a, b) => Number(a.timestampMs) - Number(b.timestampMs));
            const latest = sortedAsc[sortedAsc.length - 1];
            const state = computeMobileCycleState(sortedAsc, cooldownMode, nowMs);
            const displayName = [...sortedAsc].reverse().find((r) => r.name && r.name.trim())?.name || "";
            const lastApp = latest?.app || "UPI";
            const todayTotal = sortedAsc
                .filter((r) => isSameCalendarDay(Number(r.timestampMs), nowMs))
                .reduce((acc, r) => acc + (Number(r.amount) || 0), 0);

            list.push({
                mobile,
                name: displayName,
                lastApp,
                latestTimestampMs: Number(latest?.timestampMs || 0),
                todayTotal,
                totalCount: sortedAsc.length,
                state
            });
        }
        return list;
    }

    function checkUnlockTransitions(summaries) {
        if (!hasInitialSnapshot) {
            summaries.forEach((s) => previousStatuses.set(s.mobile, s.state.status));
            return;
        }
        let unlockedAny = false;
        const nextMap = new Map();
        for (const s of summaries) {
            const prev = previousStatuses.get(s.mobile);
            nextMap.set(s.mobile, s.state.status);
            if (prev && !prev.startsWith("READY") && s.state.isReady) {
                unlockedAny = true;
                const label = s.name ? `${s.mobile} (${s.name})` : s.mobile;
                const slotText = s.state.status === "READY_SECOND" ? "2nd Payment Ready (30m wait done!)" : "24h Cooldown Complete (0/2 Ready!)";
                showToast(`Unlocked: ${label}`, slotText, "emerald");
            }
        }
        previousStatuses = nextMap;
        if (unlockedAny && alertSoundEnabled) {
            playUnlockChime();
        }
    }

    function renderLiveEligibility() {
        if (!liveBanner || !mobileInput) return;
        const mob = normalizeMobile(mobileInput.value);
        if (mob.length !== 10) {
            liveBanner.classList.add("hidden");
            return;
        }

        const nowMs = Date.now();
        const records = allLogs.filter((r) => normalizeMobile(r.mobile) === mob);
        const state = computeMobileCycleState(records, cooldownMode, nowMs);
        const knownName = [...records].sort((a, b) => Number(b.timestampMs) - Number(a.timestampMs)).find((r) => r.name)?.name;
        if (knownName && nameInput && !nameInput.value.trim()) {
            nameInput.placeholder = `Saved: ${knownName}`;
        }

        liveBanner.classList.remove("hidden");
        if (state.status === "READY_FIRST") {
            liveBanner.className = "mt-3.5 rounded-xl p-3 border border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300 text-xs flex flex-wrap items-center justify-between gap-2";
            liveBanner.innerHTML = `
                <div class="flex items-center gap-2 font-semibold">
                    <span class="material-symbols-outlined text-[18px] text-emerald-500">check_circle</span>
                    <span><strong class="font-mono">${mob}</strong> &mdash; READY (0/2 used). Saving now starts the 30-minute timer for the 2nd payment.</span>
                </div>
                <span class="font-bold uppercase tracking-wider text-[11px] px-2 py-0.5 rounded-lg bg-emerald-500/20 text-emerald-500">Slot 1 Open</span>
            `;
        } else if (state.status === "WAIT_30M") {
            liveBanner.className = "mt-3.5 rounded-xl p-3 border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 text-xs flex flex-wrap items-center justify-between gap-2";
            liveBanner.innerHTML = `
                <div class="flex items-center gap-2 font-semibold">
                    <span class="material-symbols-outlined text-[18px] text-amber-500">hourglass_top</span>
                    <span><strong class="font-mono">${mob}</strong> &mdash; WAIT 30 MIN (1/2 used at ${formatTimeShort(state.cyclePayments[0].timestampMs)}). Ready at <strong>${formatUnlockLabel(state.unlockAtMs, nowMs)}</strong>.</span>
                </div>
                <span class="font-mono font-bold text-sm text-amber-500 tabular-nums">${formatCountdown(state.remainingMs)} left</span>
            `;
        } else if (state.status === "READY_SECOND") {
            liveBanner.className = "mt-3.5 rounded-xl p-3 border border-teal-500/40 bg-teal-500/10 text-teal-700 dark:text-teal-300 text-xs flex flex-wrap items-center justify-between gap-2";
            liveBanner.innerHTML = `
                <div class="flex items-center gap-2 font-semibold">
                    <span class="material-symbols-outlined text-[18px] text-teal-500">task_alt</span>
                    <span><strong class="font-mono">${mob}</strong> &mdash; 2ND PAYMENT READY (30m wait over). After 2nd payment, 24h cooldown starts.</span>
                </div>
                <span class="font-bold uppercase tracking-wider text-[11px] px-2 py-0.5 rounded-lg bg-teal-500/20 text-teal-400">Slot 2 Open</span>
            `;
        } else {
            liveBanner.className = "mt-3.5 rounded-xl p-3 border border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300 text-xs flex flex-wrap items-center justify-between gap-2";
            liveBanner.innerHTML = `
                <div class="flex items-center gap-2 font-semibold">
                    <span class="material-symbols-outlined text-[18px] text-rose-500">lock_clock</span>
                    <span><strong class="font-mono">${mob}</strong> &mdash; 24H LOCKED (2/2 done). Unlocks at <strong>${formatUnlockLabel(state.unlockAtMs, nowMs)}</strong>.</span>
                </div>
                <span class="font-mono font-bold text-sm text-rose-500 tabular-nums">${formatCountdown(state.remainingMs)} left</span>
            `;
        }
    }

    function renderKPIs(summaries, nowMs) {
        const ready = summaries.filter((s) => s.state.isReady);
        const wait30 = summaries.filter((s) => s.state.status === "WAIT_30M").sort((a, b) => a.state.remainingMs - b.state.remainingMs);
        const locked = summaries.filter((s) => s.state.status === "LOCKED_24H").sort((a, b) => a.state.remainingMs - b.state.remainingMs);

        const todayLogs = allLogs.filter((l) => isSameCalendarDay(Number(l.timestampMs), nowMs));
        const todayVol = todayLogs.reduce((acc, l) => acc + (Number(l.amount) || 0), 0);

        document.getElementById("kpi-ready-count").textContent = String(ready.length);
        document.getElementById("kpi-ready-sub").textContent = `${ready.filter((r) => r.state.usedCount === 1).length} slot-2 • ${ready.filter((r) => r.state.usedCount === 0).length} fresh`;

        document.getElementById("kpi-wait30-count").textContent = String(wait30.length);
        document.getElementById("kpi-wait30-sub").textContent = wait30.length > 0 ? `Next in ${formatCountdown(wait30[0].state.remainingMs)}` : "No number in 30m wait";

        document.getElementById("kpi-locked-count").textContent = String(locked.length);
        document.getElementById("kpi-locked-sub").textContent = locked.length > 0 ? `Next in ${formatCountdown(locked[0].state.remainingMs)}` : "None locked";

        document.getElementById("kpi-today-volume").textContent = formatINR(todayVol);
        document.getElementById("kpi-today-txns").textContent = `${todayLogs.length} txns • ${summaries.length} nos tracked`;

        // Update filter tabs counts & styles
        const counts = {
            ALL: summaries.length,
            READY: ready.length,
            WAIT_30M: wait30.length,
            LOCKED_24H: locked.length
        };
        document.querySelectorAll(".filter-tab-btn").forEach((btn) => {
            const key = btn.dataset.filter;
            const span = btn.querySelector(".tab-count");
            if (span) span.textContent = String(counts[key] ?? 0);
            const active = key === activeFilter;
            btn.className = `filter-tab-btn px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                active
                    ? "bg-emerald-500 text-white shadow-md shadow-emerald-500/20"
                    : "bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            }`;
        });
    }

    function renderMobileCards(summaries, nowMs) {
        if (!trackerGrid) return;

        // Datalist refresh
        if (knownMobilesList) {
            knownMobilesList.innerHTML = summaries
                .map((s) => `<option value="${s.mobile}">${s.name ? escapeHtml(s.name) : "Saved Number"}</option>`)
                .join("");
        }

        const q = searchQuery.trim().toLowerCase();
        let filtered = summaries.filter((s) => {
            if (activeFilter === "READY" && !s.state.isReady) return false;
            if (activeFilter === "WAIT_30M" && s.state.status !== "WAIT_30M") return false;
            if (activeFilter === "LOCKED_24H" && s.state.status !== "LOCKED_24H") return false;
            if (q) {
                const haystack = `${s.mobile} ${s.name} ${s.lastApp}`.toLowerCase();
                if (!haystack.includes(q)) return false;
            }
            return true;
        });

        filtered.sort((a, b) => {
            if (sortMode === "RECENT_TXN") {
                return b.latestTimestampMs - a.latestTimestampMs;
            }
            if (sortMode === "UNLOCK_SOONEST") {
                const ua = a.state.isReady ? 0 : (a.state.unlockAtMs || 0);
                const ub = b.state.isReady ? 0 : (b.state.unlockAtMs || 0);
                if (ua !== ub) return ua - ub;
                return b.latestTimestampMs - a.latestTimestampMs;
            }
            // Default: READY_THEN_UNLOCK (Ready 2nd -> Ready 1st -> Wait 30m soonest -> Locked 24h soonest)
            const priority = (st) => (st.status === "READY_SECOND" ? 0 : st.status === "READY_FIRST" ? 1 : st.status === "WAIT_30M" ? 2 : 3);
            const pa = priority(a.state);
            const pb = priority(b.state);
            if (pa !== pb) return pa - pb;
            if (!a.state.isReady && !b.state.isReady) {
                return (a.state.unlockAtMs || 0) - (b.state.unlockAtMs || 0);
            }
            return b.latestTimestampMs - a.latestTimestampMs;
        });

        if (filtered.length === 0) {
            trackerGrid.innerHTML = `
                <div class="col-span-full py-10 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700">
                    <span class="material-symbols-outlined text-3xl text-slate-400">qr_code_2</span>
                    <p class="text-sm font-semibold text-slate-600 dark:text-slate-300 mt-1">No mobile numbers match this filter</p>
                    <p class="text-xs text-slate-400 mt-0.5">Log a 10-digit mobile UPI withdrawal above to start live 30m &amp; 24h countdown tracking.</p>
                </div>
            `;
            return;
        }

        trackerGrid.innerHTML = filtered.map((item) => {
            const st = item.state;
            const c = st.cyclePayments;
            const slot1 = c[0] || null;
            const slot2 = c[1] || null;

            let badgeHtml = "";
            let borderClass = "";
            let timerDisplay = "";
            let barClass = "bg-emerald-500";
            let actionBtnClass = "bg-emerald-500 hover:bg-emerald-400 text-white";
            let actionLabel = "+ Log Now";

            if (st.status === "READY_FIRST") {
                borderClass = "border-emerald-500/35 hover:border-emerald-500/60";
                badgeHtml = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-emerald-500/15 text-emerald-500 border border-emerald-500/30">Ready (0/2)</span>`;
                timerDisplay = `<div class="text-sm font-display font-bold text-emerald-500">Available Now</div><div class="text-[11px] text-slate-400">Fresh 2-txn cycle open</div>`;
                actionLabel = "+ Pay #1";
            } else if (st.status === "READY_SECOND") {
                borderClass = "border-teal-500/45 hover:border-teal-400";
                badgeHtml = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-teal-500/15 text-teal-400 border border-teal-500/30">2nd Ready (1/2)</span>`;
                timerDisplay = `<div class="text-sm font-display font-bold text-teal-400">30m Done &bull; Pay #2</div><div class="text-[11px] text-slate-400">1 slot left before 24h lock</div>`;
                barClass = "bg-teal-500";
                actionBtnClass = "bg-teal-500 hover:bg-teal-400 text-white";
                actionLabel = "+ Pay #2";
            } else if (st.status === "WAIT_30M") {
                borderClass = "border-amber-500/45 hover:border-amber-400";
                badgeHtml = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-500/15 text-amber-500 border border-amber-500/30">Wait 30m (1/2)</span>`;
                timerDisplay = `
                    <div class="text-lg font-mono font-extrabold text-amber-500 tabular-nums leading-none">${formatCountdown(st.remainingMs)}</div>
                    <div class="text-[11px] text-slate-400 mt-0.5">Unlocks ${formatUnlockLabel(st.unlockAtMs, nowMs)}</div>
                `;
                barClass = "bg-amber-500";
                actionBtnClass = "bg-slate-200 dark:bg-slate-800 hover:bg-amber-500/20 text-slate-700 dark:text-amber-300";
                actionLabel = "Log";
            } else {
                borderClass = "border-rose-500/40 hover:border-rose-400/70";
                badgeHtml = `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-rose-500/15 text-rose-500 border border-rose-500/30">24h Locked (2/2)</span>`;
                timerDisplay = `
                    <div class="text-lg font-mono font-extrabold text-rose-500 tabular-nums leading-none">${formatCountdown(st.remainingMs)}</div>
                    <div class="text-[11px] text-slate-400 mt-0.5">Unlocks ${formatUnlockLabel(st.unlockAtMs, nowMs)}</div>
                `;
                barClass = "bg-rose-500";
                actionBtnClass = "bg-slate-200 dark:bg-slate-800 hover:bg-rose-500/20 text-slate-700 dark:text-rose-300";
                actionLabel = "Log";
            }

            const slot1Text = slot1
                ? `${formatTimeShort(slot1.timestampMs)}${slot1.amount ? ` &bull; ${formatINR(slot1.amount)}` : ""}`
                : "Available";
            const slot2Text = slot2
                ? `${formatTimeShort(slot2.timestampMs)}${slot2.amount ? ` &bull; ${formatINR(slot2.amount)}` : ""}`
                : (st.status === "WAIT_30M" ? "Wait 30m..." : "Available");

            return `
                <article class="rounded-2xl p-3.5 bg-white/90 dark:bg-slate-900/90 border ${borderClass} transition-all flex flex-col justify-between gap-3">
                    <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                            <div class="flex items-center gap-1.5">
                                <button type="button" class="copy-mobile-btn font-mono font-extrabold text-base tracking-tight text-slate-900 dark:text-white hover:text-emerald-400 transition-colors" data-mobile="${item.mobile}" title="Click to copy mobile">
                                    ${item.mobile}
                                </button>
                                <span class="material-symbols-outlined text-[13px] text-slate-400">content_copy</span>
                            </div>
                            <div class="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                ${item.name ? escapeHtml(item.name) : "No label"} &bull; <span class="text-slate-400">${escapeHtml(item.lastApp)}</span>
                            </div>
                        </div>
                        ${badgeHtml}
                    </div>

                    <div class="flex items-center justify-between gap-2 bg-slate-100/80 dark:bg-slate-950/70 rounded-xl px-3 py-2 border border-slate-200/70 dark:border-slate-800/80">
                        <div>${timerDisplay}</div>
                        <div class="text-right">
                            <div class="text-[10px] font-bold uppercase text-slate-400">Today</div>
                            <div class="text-xs font-mono font-bold text-slate-700 dark:text-slate-200 tabular-nums">${formatINR(item.todayTotal)}</div>
                        </div>
                    </div>

                    <!-- 2 Slot Indicators -->
                    <div class="grid grid-cols-2 gap-2 text-[11px]">
                        <div class="px-2.5 py-1.5 rounded-lg border ${slot1 ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-300" : "bg-slate-100/60 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800 text-slate-400"}">
                            <div class="text-[9px] font-bold uppercase tracking-wider opacity-75">Txn #1</div>
                            <div class="font-mono font-semibold truncate text-slate-700 dark:text-slate-200">${slot1Text}</div>
                        </div>
                        <div class="px-2.5 py-1.5 rounded-lg border ${slot2 ? "bg-indigo-500/10 border-indigo-500/30 text-indigo-300" : "bg-slate-100/60 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800 text-slate-400"}">
                            <div class="text-[9px] font-bold uppercase tracking-wider opacity-75">Txn #2</div>
                            <div class="font-mono font-semibold truncate text-slate-700 dark:text-slate-200">${slot2Text}</div>
                        </div>
                    </div>

                    <!-- Progress Bar + Actions -->
                    <div class="space-y-2.5">
                        <div class="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                            <div class="h-full ${barClass} transition-all duration-500" style="width: ${Math.max(4, Math.round(st.progressPct))}%"></div>
                        </div>
                        <div class="flex items-center justify-between gap-2">
                            <div class="flex items-center gap-1.5">
                                <button type="button" class="filter-history-btn px-2 py-1 rounded-lg text-[11px] font-semibold text-slate-500 hover:text-indigo-400 hover:bg-indigo-500/10 transition-colors" data-mobile="${item.mobile}">
                                    History (${item.totalCount})
                                </button>
                            </div>
                            <button type="button" class="quick-prefill-btn px-3 py-1 rounded-lg text-xs font-bold transition-colors ${actionBtnClass}" data-mobile="${item.mobile}" data-name="${escapeHtml(item.name)}" data-app="${escapeHtml(item.lastApp)}">
                                ${actionLabel}
                            </button>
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
            return `
                <tr class="hover:bg-slate-50 dark:hover:bg-slate-900/60 transition-colors">
                    <td class="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-200 whitespace-nowrap">${formatDateTimeDisplay(Number(row.timestampMs))}</td>
                    <td class="py-2.5 px-3 font-mono font-bold text-slate-900 dark:text-white whitespace-nowrap">${mob}</td>
                    <td class="py-2.5 px-3 text-slate-600 dark:text-slate-300">
                        <span class="font-medium">${escapeHtml(row.name || "-")}</span>
                        ${row.note ? `<span class="text-[11px] text-slate-400 block">${escapeHtml(row.note)}</span>` : ""}
                    </td>
                    <td class="py-2.5 px-3 whitespace-nowrap">
                        <span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">${escapeHtml(row.app || "UPI")}</span>
                    </td>
                    <td class="py-2.5 px-3 text-right font-mono font-bold text-emerald-500 whitespace-nowrap tabular-nums">${row.amount ? formatINR(row.amount) : "-"}</td>
                    <td class="py-2.5 px-3 text-slate-500 dark:text-slate-400 whitespace-nowrap">${escapeHtml(row.enteredBy || "Admin")}</td>
                    <td class="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                        <button type="button" class="edit-log-btn px-2 py-1 rounded-lg text-[11px] font-semibold text-indigo-400 hover:bg-indigo-500/15" data-id="${escapeHtml(row.id)}">Edit Time</button>
                        <button type="button" class="delete-log-btn px-2 py-1 rounded-lg text-[11px] font-semibold text-rose-400 hover:bg-rose-500/15" data-id="${escapeHtml(row.id)}">Delete</button>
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
        const summaries = buildMobileSummaries(nowMs);
        checkUnlockTransitions(summaries);
        renderKPIs(summaries, nowMs);
        renderMobileCards(summaries, nowMs);
        renderLiveEligibility();
    }

    function renderAll() {
        renderDynamicTimers();
        renderLogsTable();
    }

    // Firestore Real-time Subscription
    const colRef = collection(db, COLLECTION_NAME);
    onSnapshot(colRef, (snapshot) => {
        const next = [];
        snapshot.forEach((docSnap) => {
            const data = docSnap.data() || {};
            if (data.timestampMs) {
                next.push({ id: docSnap.id, ...data });
            }
        });
        allLogs = next;
        renderAll();
        hasInitialSnapshot = true;

        const syncDot = document.getElementById("sync-dot");
        const syncLabel = document.getElementById("sync-label");
        if (syncDot && syncLabel) {
            syncDot.className = "w-1.5 h-1.5 rounded-full bg-emerald-400";
            syncLabel.textContent = "Live Synced";
        }
    }, (err) => {
        console.error("UPI Cash Tracker Firestore error:", err);
        const syncDot = document.getElementById("sync-dot");
        const syncLabel = document.getElementById("sync-label");
        if (syncDot && syncLabel) {
            syncDot.className = "w-1.5 h-1.5 rounded-full bg-rose-500";
            syncLabel.textContent = "Sync Error";
        }
    });

    // Save withdrawal entry
    async function commitWithdrawal(payload) {
        const id = `upi_${payload.timestampMs}_${Math.random().toString(36).slice(2, 7)}`;
        await setDoc(doc(db, COLLECTION_NAME, id), {
            mobile: payload.mobile,
            name: payload.name,
            amount: payload.amount,
            app: payload.app,
            timestampMs: payload.timestampMs,
            note: payload.note,
            enteredBy: userName,
            createdAt: serverTimestamp(),
            updatedAtMs: Date.now()
        });
        showToast(`Saved ${payload.mobile}`, `${payload.amount ? formatINR(payload.amount) + " • " : ""}${payload.app} logged`, "emerald");
        if (mobileInput) mobileInput.value = "";
        if (nameInput) { nameInput.value = ""; nameInput.placeholder = "e.g. Ramesh / Self"; }
        if (amountInput) amountInput.value = "";
        if (noteInput) noteInput.value = "";
        setDateTimeNow();
        renderLiveEligibility();
    }

    logForm?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const mobile = normalizeMobile(mobileInput?.value);
        if (mobile.length !== 10) {
            showToast("Invalid Mobile Number", "Please enter a valid 10-digit mobile number.", "rose");
            mobileInput?.focus();
            return;
        }
        const parsedMs = datetimeInput?.value ? new Date(datetimeInput.value).getTime() : Date.now();
        if (!Number.isFinite(parsedMs)) {
            showToast("Invalid Date/Time", "Please select a valid payment time.", "rose");
            return;
        }
        const payload = {
            mobile,
            name: toTitleCase(nameInput?.value || ""),
            amount: Math.max(0, Number(amountInput?.value || 0)),
            app: appSelect?.value || "PhonePe",
            timestampMs: parsedMs,
            note: toTitleCase(noteInput?.value || "")
        };

        // Check active cooldown status relative to the entry's own timestamp or now
        const existing = allLogs.filter((r) => normalizeMobile(r.mobile) === mobile);
        const st = computeMobileCycleState(existing, cooldownMode, parsedMs);
        if (!st.isReady) {
            pendingOverridePayload = payload;
            const waitKind = st.status === "WAIT_30M" ? "30-minute gap" : "24-hour cooldown";
            overrideMsg.innerHTML = `<strong class="font-mono">${mobile}</strong> is currently inside its <strong>${waitKind}</strong> (${formatCountdown(st.remainingMs)} remaining, unlocks at <strong>${formatUnlockLabel(st.unlockAtMs, parsedMs)}</strong>). Do you still want to log this entry?`;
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
            console.error(err);
            showToast("Save Failed", err.message || "Could not save entry", "rose");
        }
    });

    // Quick form helpers
    mobileInput?.addEventListener("input", () => {
        const digits = String(mobileInput.value || "").replace(/\D/g, "").slice(0, 10);
        if (mobileInput.value !== digits) mobileInput.value = digits;
        renderLiveEligibility();
    });

    document.getElementById("set-now-btn")?.addEventListener("click", setDateTimeNow);
    document.getElementById("reset-form-btn")?.addEventListener("click", () => {
        logForm?.reset();
        if (nameInput) nameInput.placeholder = "e.g. Ramesh / Self";
        setDateTimeNow();
        renderLiveEligibility();
    });

    document.querySelectorAll(".quick-amt-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            if (amountInput) {
                amountInput.value = btn.dataset.amt || "";
                amountInput.focus();
            }
        });
    });

    // Filter tabs & search/sort
    document.querySelectorAll(".filter-tab-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            activeFilter = btn.dataset.filter || "ALL";
            renderAll();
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

    // Delegated card actions
    trackerGrid?.addEventListener("click", (e) => {
        const copyBtn = e.target.closest(".copy-mobile-btn");
        if (copyBtn) {
            const mob = copyBtn.dataset.mobile;
            if (mob && navigator.clipboard) {
                navigator.clipboard.writeText(mob).then(() => {
                    showToast("Copied Mobile", `${mob} copied to clipboard`, "emerald");
                }).catch(() => {});
            }
            return;
        }

        const histBtn = e.target.closest(".filter-history-btn");
        if (histBtn) {
            logsFilterMobile = histBtn.dataset.mobile || "";
            renderLogsTable();
            document.getElementById("logs-table-body")?.scrollIntoView({ behavior: "smooth", block: "center" });
            return;
        }

        const prefillBtn = e.target.closest(".quick-prefill-btn");
        if (prefillBtn) {
            const mob = prefillBtn.dataset.mobile || "";
            const nm = prefillBtn.dataset.name || "";
            const ap = prefillBtn.dataset.app || "PhonePe";
            if (mobileInput) mobileInput.value = mob;
            if (nameInput) nameInput.value = nm;
            if (appSelect && [...appSelect.options].some((o) => o.value === ap)) {
                appSelect.value = ap;
            }
            setDateTimeNow();
            renderLiveEligibility();
            document.getElementById("quick-log-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
            amountInput?.focus();
        }
    });

    // Delegated log table actions (Edit / Delete)
    logsTableBody?.addEventListener("click", async (e) => {
        const editBtn = e.target.closest(".edit-log-btn");
        if (editBtn) {
            const id = editBtn.dataset.id;
            const entry = allLogs.find((r) => r.id === id);
            if (!entry) return;
            document.getElementById("edit-doc-id").value = entry.id;
            document.getElementById("edit-mobile").value = normalizeMobile(entry.mobile);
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
            if (!confirm(`Delete payment entry for ${entry.mobile} (${formatINR(entry.amount || 0)})?`)) return;
            try {
                await deleteDoc(doc(db, COLLECTION_NAME, id));
                showToast("Entry Deleted", `${entry.mobile} payment removed`, "amber");
            } catch (err) {
                console.error(err);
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
        const ts = new Date(document.getElementById("edit-datetime").value).getTime();
        if (!id || mobile.length !== 10 || !Number.isFinite(ts)) {
            showToast("Invalid Edit Data", "Check mobile number and time.", "rose");
            return;
        }
        try {
            await setDoc(doc(db, COLLECTION_NAME, id), {
                mobile,
                name: toTitleCase(document.getElementById("edit-name").value),
                amount: Math.max(0, Number(document.getElementById("edit-amount").value || 0)),
                app: document.getElementById("edit-app").value || "PhonePe",
                timestampMs: ts,
                note: toTitleCase(document.getElementById("edit-note").value),
                updatedAtMs: Date.now()
            }, { merge: true });
            editModal?.classList.add("hidden");
            showToast("Entry Updated", `${mobile} timestamp updated`, "emerald");
        } catch (err) {
            console.error(err);
            showToast("Update Failed", err.message || "Could not update entry", "rose");
        }
    });

    // Live 1-second timer tick
    setInterval(renderDynamicTimers, 1000);
}
