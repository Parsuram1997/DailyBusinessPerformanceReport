// mab-engine.js — Pure Monthly Average Balance (MAB) Calculation & Smart Alert Engine
// Important:
// - MAB uses FULL calendar month days as the denominator (missing days = ₹0 in actual MAB).
// - Current Available Balance is strictly the latest recorded closing balance (never confused with MAB).
// - All calculations are account-specific and month-specific.

export function round2(num) {
    return Math.round((Number(num) || 0) * 100) / 100;
}

export function formatINR(val, decimals = 0) {
    const n = Number(val) || 0;
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    return `${sign}₹${abs.toLocaleString('en-IN', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    })}`;
}

export function toLocalISODate(dateObj = new Date()) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

export function getCurrentMonthStr(dateObj = new Date()) {
    return `${dateObj.getFullYear()}-${String(dateObj.getMonth() + 1).padStart(2, '0')}`;
}

export function getDaysInMonth(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(String(monthStr || ''))) return 30;
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(y, m, 0).getDate();
}

export function formatMonthLabel(monthStr) {
    if (!/^\d{4}-\d{2}$/.test(String(monthStr || ''))) return monthStr || '';
    const [y, m] = monthStr.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

export function getMonthDateString(monthStr, dayNum) {
    return `${monthStr}-${String(dayNum).padStart(2, '0')}`;
}

/**
 * Computes complete Monthly Average Balance metrics for one account in one calendar month.
 * @param {Object} account
 * @param {Array} monthEntries - daily balance records for THIS account in THIS monthStr
 * @param {String} monthStr - 'YYYY-MM'
 * @param {String} todayStr - 'YYYY-MM-DD'
 */
export function calculateAccountMAB(account, monthEntries = [], monthStr = getCurrentMonthStr(), todayStr = toLocalISODate()) {
    const daysInMonth = getDaysInMonth(monthStr);
    const minRaw = Number(account?.minMabRequirement);
    const reqRaw = Number(account?.requiredMabAmount);
    const minMabRequirement = Math.max(0, Number.isFinite(minRaw) ? minRaw : 0);
    const requiredMab = Math.max(0, (Number.isFinite(reqRaw) && reqRaw > 0) ? reqRaw : minMabRequirement);
    const alertThresholdPct = Math.min(100, Math.max(10, Number(account?.alertThreshold ?? 85) || 85));

    // Map unique entry per calendar day (latest timestamp wins if somehow duplicated externally)
    const byDate = new Map();
    (monthEntries || []).forEach(e => {
        if (!e || !e.date || !String(e.date).startsWith(monthStr + '-')) return;
        byDate.set(e.date, {
            ...e,
            closingBalance: Number(e.closingBalance || 0)
        });
    });

    const todayMonth = todayStr.slice(0, 7);
    const isPastMonth = monthStr < todayMonth;
    const isFutureMonth = monthStr > todayMonth;
    const todayDay = Math.min(daysInMonth, Math.max(1, Number(todayStr.slice(8, 10)) || 1));

    // Build calendar array 1..daysInMonth; missing days count strictly as 0 for Actual MAB
    const dailyGrid = [];
    let accumulatedBalanceTotal = 0;
    let recordedDaysCount = 0;
    let latestEntry = null;
    let maxRecordedDay = 0;

    for (let d = 1; d <= daysInMonth; d++) {
        const dStr = getMonthDateString(monthStr, d);
        const rec = byDate.get(dStr) || null;
        const bal = rec ? Number(rec.closingBalance || 0) : 0;
        accumulatedBalanceTotal += bal;
        if (rec) {
            recordedDaysCount++;
            if (!latestEntry || dStr >= latestEntry.date) latestEntry = rec;
            if (d > maxRecordedDay) maxRecordedDay = d;
        }
        dailyGrid.push({
            day: d,
            date: dStr,
            entry: rec,
            hasEntry: Boolean(rec),
            closingBalance: bal,
            isToday: dStr === todayStr,
            isPastOrToday: isPastMonth || (!isFutureMonth && d <= todayDay),
            isFuture: isFutureMonth || (!isPastMonth && d > todayDay)
        });
    }

    accumulatedBalanceTotal = round2(accumulatedBalanceTotal);

    // Remaining days calculation:
    // - Past month: 0 remaining days
    // - Future month: all daysInMonth remaining
    // - Current month: days after max completed day (today if today has an entry, else from today onwards inclusive)
    let daysPassed = 0;
    let remainingDays = 0;
    if (isPastMonth) {
        daysPassed = daysInMonth;
        remainingDays = 0;
    } else if (isFutureMonth) {
        daysPassed = 0;
        remainingDays = daysInMonth;
    } else {
        const hasTodayEntry = byDate.has(todayStr);
        const completedDayCutoff = hasTodayEntry ? todayDay : (todayDay - 1);
        const effectiveCutoff = Math.max(completedDayCutoff, maxRecordedDay);
        daysPassed = Math.min(daysInMonth, effectiveCutoff);
        remainingDays = Math.max(0, daysInMonth - daysPassed);
    }

    const totalRequiredMonthlyBalance = round2(requiredMab * daysInMonth);

    // Mandatory Rule: Full calendar month denominator; missing days count as zero!
    const currentActualMab = round2(accumulatedBalanceTotal / daysInMonth);
    const mabPaceToDate = daysPassed > 0 ? round2(accumulatedBalanceTotal / daysPassed) : 0;
    const currentAvailableBalance = latestEntry ? round2(latestEntry.closingBalance) : 0;

    // Projected Month-End MAB (Estimate): fills remaining days with latest available balance in this month
    const assumedRemainingDailyBal = latestEntry ? currentAvailableBalance : 0;
    const projectedTotalBalance = round2(accumulatedBalanceTotal + (assumedRemainingDailyBal * remainingDays));
    const projectedMonthEndMab = round2(projectedTotalBalance / daysInMonth);

    // Remaining balance calculations ("How Much Should I Maintain?")
    const remainingRequiredTotal = round2(Math.max(0, totalRequiredMonthlyBalance - accumulatedBalanceTotal));
    const hasMonthShortfallTotal = remainingRequiredTotal > 0.01;
    const isMathematicallyImpossible = remainingDays === 0 && hasMonthShortfallTotal;

    const requiredRemainingDailyAvg = !hasMonthShortfallTotal
        ? 0
        : (remainingDays > 0 ? round2(remainingRequiredTotal / remainingDays) : null);

    // Shortfall & Surplus (Monthly Average basis + Cumulative Total basis)
    const mabShortfall = round2(Math.max(0, requiredMab - currentActualMab));
    const mabSurplus = round2(Math.max(0, currentActualMab - requiredMab));
    const projectedShortfall = round2(Math.max(0, requiredMab - projectedMonthEndMab));

    const achievementPct = requiredMab > 0
        ? round2((currentActualMab / requiredMab) * 100)
        : (accumulatedBalanceTotal > 0 ? 100 : 100);
    const projectedAchievementPct = requiredMab > 0
        ? round2((projectedMonthEndMab / requiredMab) * 100)
        : 100;

    // Missing days up to today (or full month if past month) that still have no entry
    const missingPassedDays = dailyGrid.filter(g => g.isPastOrToday && !g.hasEntry).map(g => g.date);
    const hasTodayUpdate = !isPastMonth && !isFutureMonth ? byDate.has(todayStr) : true;

    // Status classification:
    // - ACHIEVED (Green): currentActualMab >= requiredMab (or requiredMab == 0)
    // - AT_RISK (Orange): currentActualMab < requiredMab AND remainingDays > 0 AND (projected >= threshold or pace >= threshold)
    // - NOT_ACHIEVED (Red): remainingDays == 0 with shortfall, OR projected/pace badly below alert threshold
    let status = 'NOT_ACHIEVED';
    let statusLabel = 'MAB Not Achieved';
    let statusColor = 'rose';

    if (currentActualMab >= requiredMab - 0.01) {
        status = 'ACHIEVED';
        statusLabel = 'MAB Achieved';
        statusColor = 'emerald';
    } else if (remainingDays > 0 && (projectedMonthEndMab >= requiredMab * (alertThresholdPct / 100) || achievementPct >= alertThresholdPct)) {
        status = 'AT_RISK';
        statusLabel = 'MAB at Risk';
        statusColor = 'amber';
    } else if (remainingDays > 0 && recordedDaysCount > 0 && requiredRemainingDailyAvg !== null && requiredRemainingDailyAvg <= requiredMab * 1.25) {
        status = 'AT_RISK';
        statusLabel = 'MAB at Risk';
        statusColor = 'amber';
    } else {
        status = 'NOT_ACHIEVED';
        statusLabel = 'MAB Not Achieved';
        statusColor = 'rose';
    }

    const isUnusuallyHighDailyReq = requiredRemainingDailyAvg !== null && requiredMab > 0 && requiredRemainingDailyAvg > requiredMab * 1.5;

    return {
        monthStr,
        daysInMonth,
        daysPassed,
        remainingDays,
        recordedDaysCount,
        missingPassedDaysCount: missingPassedDays.length,
        missingPassedDays,
        hasTodayUpdate,
        isPastMonth,
        isFutureMonth,
        minMabRequirement,
        requiredMab,
        alertThresholdPct,
        totalRequiredMonthlyBalance,
        accumulatedBalanceTotal,
        currentActualMab,
        mabPaceToDate,
        currentAvailableBalance,
        latestEntryDate: latestEntry ? latestEntry.date : null,
        projectedMonthEndMab,
        projectedTotalBalance,
        remainingRequiredTotal,
        requiredRemainingDailyAvg,
        mabShortfall,
        mabSurplus,
        projectedShortfall,
        achievementPct: Math.max(0, achievementPct),
        projectedAchievementPct: Math.max(0, projectedAchievementPct),
        isMathematicallyImpossible,
        isUnusuallyHighDailyReq,
        status,
        statusLabel,
        statusColor,
        dailyGrid
    };
}

/**
 * Interactive What-If Calculator for "How Much Should I Maintain?"
 */
export function simulateWhatIfMab(metrics, dailyMaintainBalance) {
    const val = Math.max(0, Number(dailyMaintainBalance) || 0);
    const { accumulatedBalanceTotal, remainingDays, daysInMonth, requiredMab, requiredRemainingDailyAvg, isMathematicallyImpossible } = metrics;
    const simTotal = round2(accumulatedBalanceTotal + (val * remainingDays));
    const simMab = round2(daysInMonth > 0 ? simTotal / daysInMonth : 0);
    const diff = round2(simMab - requiredMab);
    const willAchieve = !isMathematicallyImpossible && simMab >= requiredMab - 0.01;
    const isImpossibleWithAmount = remainingDays === 0 ? metrics.mabShortfall > 0.01 : (!willAchieve);
    return {
        dailyMaintainBalance: val,
        projectedTotal: simTotal,
        projectedMab: simMab,
        diff,
        willAchieve,
        isImpossibleWithAmount,
        neededDailyAvg: requiredRemainingDailyAvg
    };
}

/**
 * Generates Smart Alerts across all active accounts for a selected month.
 */
export function generateSmartAlerts(accountsWithMetrics, monthStr = getCurrentMonthStr(), todayStr = toLocalISODate()) {
    const alerts = [];
    const currentMonth = todayStr.slice(0, 7);
    const isCurrentMonth = monthStr === currentMonth;

    (accountsWithMetrics || []).forEach(({ account, metrics }) => {
        const name = `${account.bankName} (${account.accountHolder || 'Account'})`;

        if (metrics.isMathematicallyImpossible) {
            alerts.push({
                severity: 'critical',
                type: 'IMPOSSIBLE',
                accountId: account.id,
                bankName: account.bankName,
                title: `${name}: MAB Target Missed (${metrics.monthStr})`,
                message: `Month closed with Actual MAB ${formatINR(metrics.currentActualMab)} against target ${formatINR(metrics.requiredMab)}. Shortfall: ${formatINR(metrics.mabShortfall)}.`
            });
            return;
        }

        if (metrics.status === 'NOT_ACHIEVED' && metrics.requiredMab > 0) {
            alerts.push({
                severity: 'critical',
                type: 'BELOW_TARGET',
                accountId: account.id,
                bankName: account.bankName,
                title: `${name}: Below MAB Target`,
                message: `Current MAB is ${formatINR(metrics.currentActualMab)} (${metrics.achievementPct.toFixed(1)}% of ${formatINR(metrics.requiredMab)}). Maintain ${formatINR(metrics.requiredRemainingDailyAvg || 0)}/day for remaining ${metrics.remainingDays} days.`
            });
        } else if (metrics.status === 'AT_RISK' && metrics.projectedMonthEndMab < metrics.requiredMab) {
            alerts.push({
                severity: 'warning',
                type: 'AT_RISK_CHARGES',
                accountId: account.id,
                bankName: account.bankName,
                title: `${name}: Risk of MAB Non-Maintenance Charges`,
                message: `At current balance (${formatINR(metrics.currentAvailableBalance)}), projected month-end MAB is ${formatINR(metrics.projectedMonthEndMab)} vs required ${formatINR(metrics.requiredMab)}.`
            });
        }

        if (metrics.isUnusuallyHighDailyReq) {
            alerts.push({
                severity: 'warning',
                type: 'HIGH_DAILY_REQUIRED',
                accountId: account.id,
                bankName: account.bankName,
                title: `${name}: Unusually High Daily Balance Needed`,
                message: `You need an average closing balance of ${formatINR(metrics.requiredRemainingDailyAvg)}/day for the next ${metrics.remainingDays} days (${((metrics.requiredRemainingDailyAvg / metrics.requiredMab) * 100).toFixed(0)}% of normal target).`
            });
        }

        if (isCurrentMonth && !metrics.hasTodayUpdate) {
            alerts.push({
                severity: 'info',
                type: 'DAILY_UPDATE_MISSING',
                accountId: account.id,
                bankName: account.bankName,
                title: `${name}: Today's Closing Balance Pending`,
                message: `Daily closing balance for ${todayStr} is not updated yet.${metrics.missingPassedDaysCount > 1 ? ` (${metrics.missingPassedDaysCount} days missing this month, currently counted as ₹0).` : ''}`
            });
        } else if (metrics.missingPassedDaysCount > 0 && metrics.status !== 'ACHIEVED') {
            alerts.push({
                severity: 'info',
                type: 'MISSING_DAYS',
                accountId: account.id,
                bankName: account.bankName,
                title: `${name}: ${metrics.missingPassedDaysCount} Missing Day(s) Counted as ₹0`,
                message: `Adding missed closing balances will immediately lift your Actual MAB (${formatINR(metrics.currentActualMab)}).`
            });
        }

        if (isCurrentMonth && metrics.remainingDays > 0 && metrics.remainingDays <= 5 && metrics.status !== 'ACHIEVED') {
            alerts.push({
                severity: 'critical',
                type: 'MONTH_ENDING',
                accountId: account.id,
                bankName: account.bankName,
                title: `${name}: Month Ending in ${metrics.remainingDays} Day(s)!`,
                message: `MAB target (${formatINR(metrics.requiredMab)}) not achieved yet. Remaining total needed: ${formatINR(metrics.remainingRequiredTotal)}.`
            });
        }
    });

    const rank = { critical: 0, warning: 1, info: 2 };
    return alerts.sort((a, b) => (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9));
}
