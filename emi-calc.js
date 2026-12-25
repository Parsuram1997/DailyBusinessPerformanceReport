// emi-calc.js - Deterministic EMI Financial Calculation Engine
// Uses paisa/cent (integer * 100) rounding to prevent floating-point drift across schedules.

export const MIN_DOWN_PAYMENT_PERCENT = 30;

export function round2(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function getMinDownPayment(productPrice) {
    const price = round2(productPrice || 0);
    if (price <= 0) return 0;
    return round2(price * (MIN_DOWN_PAYMENT_PERCENT / 100));
}

export function validateDownPayment(productPrice, downPayment) {
    const price = round2(productPrice || 0);
    const dp = round2(downPayment || 0);
    const minDownPayment = getMinDownPayment(price);
    const rawPct = price > 0 ? (dp / price) * 100 : 0;
    const percent = price > 0 && dp < minDownPayment
        ? Math.floor(rawPct * 10) / 10
        : round2(rawPct);
    if (dp < 0) {
        return { minDownPayment, percent, valid: false, error: 'Down Payment cannot be negative.' };
    }
    if (price > 0 && dp >= price) {
        return { minDownPayment, percent, valid: false, error: 'Down Payment must be less than Product Price.' };
    }
    if (price > 0 && dp < minDownPayment) {
        return {
            minDownPayment,
            percent,
            valid: false,
            error: `Minimum Down Payment is ${MIN_DOWN_PAYMENT_PERCENT}% of Product Price (${formatINR(minDownPayment)}).`
        };
    }
    return { minDownPayment, percent, valid: true, error: '' };
}

export function buildNextInvoiceNumber(products = [], dateStr = '') {
    const year = /^\d{4}/.test(String(dateStr || '')) ? String(dateStr).slice(0, 4) : String(new Date().getFullYear());
    const prefix = `INV-${year}-`;
    let maxSeq = Array.isArray(products) ? products.length : 0;
    (products || []).forEach(p => {
        const inv = String(p?.invoiceNumber || '');
        if (inv.startsWith(prefix)) {
            const seq = parseInt(inv.slice(prefix.length), 10);
            if (Number.isInteger(seq) && seq > maxSeq) maxSeq = seq;
        }
    });
    return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

export function formatINR(val) {
    const n = round2(val);
    const sign = n < 0 ? '-' : '';
    return sign + '₹' + Math.abs(n).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

export function addFrequencyDate(baseDateStr, stepIndex, frequency = 'MONTHLY', customDueDay = null) {
    if (!baseDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(baseDateStr)) {
        const d = new Date();
        baseDateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    const [y, m, d] = baseDateStr.split('-').map(Number);

    if (frequency === 'WEEKLY') {
        const dt = new Date(y, m - 1, d + stepIndex * 7);
        return formatDateISO(dt);
    }
    if (frequency === 'BIWEEKLY') {
        const dt = new Date(y, m - 1, d + stepIndex * 14);
        return formatDateISO(dt);
    }
    if (frequency === 'QUARTERLY') {
        const targetMonth = (m - 1) + stepIndex * 3;
        const targetDay = customDueDay ? Number(customDueDay) : d;
        return clampMonthDay(y, targetMonth, targetDay);
    }
    // Default: MONTHLY
    const targetMonth = (m - 1) + stepIndex;
    const targetDay = customDueDay ? Number(customDueDay) : d;
    return clampMonthDay(y, targetMonth, targetDay);
}

function clampMonthDay(baseYear, monthOffsetZeroBased, desiredDay) {
    const year = baseYear + Math.floor(monthOffsetZeroBased / 12);
    const month = ((monthOffsetZeroBased % 12) + 12) % 12;
    const lastDayOfMonth = new Date(year, month + 1, 0).getDate();
    const clampedDay = Math.min(Math.max(1, desiredDay), lastDayOfMonth);
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function formatDateISO(dt) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/**
 * Convert annual or monthly interest rate into per-period decimal rate
 * based on rateMode ('ANNUAL' | 'MONTHLY') and frequency ('MONTHLY' | 'WEEKLY' | 'BIWEEKLY' | 'QUARTERLY').
 */
export function getPeriodicRate(ratePercent, rateMode = 'ANNUAL', frequency = 'MONTHLY') {
    const r = Number(ratePercent);
    if (!Number.isFinite(r) || r <= 0) return 0;

    let annualPercent = rateMode === 'MONTHLY' ? r * 12 : r;
    const periodsPerYear =
        frequency === 'WEEKLY' ? 52 :
        frequency === 'BIWEEKLY' ? 26 :
        frequency === 'QUARTERLY' ? 4 : 12;

    return (annualPercent / 100) / periodsPerYear;
}

/**
 * Compute years equivalent for flat interest.
 */
export function getTenureInPeriodsAndYears(tenureCount, frequency = 'MONTHLY') {
    const n = Math.max(1, parseInt(tenureCount, 10) || 1);
    const periodsPerYear =
        frequency === 'WEEKLY' ? 52 :
        frequency === 'BIWEEKLY' ? 26 :
        frequency === 'QUARTERLY' ? 4 : 12;
    return {
        periods: n,
        years: n / periodsPerYear
    };
}

/**
 * Core EMI Schedule Generator
 * Supports:
 * - interestType: 'FLAT' | 'REDUCING'
 * - rateMode: 'ANNUAL' | 'MONTHLY'
 * - frequency: 'MONTHLY' | 'WEEKLY' | 'BIWEEKLY' | 'QUARTERLY' | 'CUSTOM'
 * - customDueDates: optional string[] (YYYY-MM-DD per installment)
 * - customAmounts: optional number[] (variable installment amounts per installment; principal/interest rebalanced)
 * - customDueDay: optional integer (1-31)
 */
export function calculateEmiSchedule(params) {
    const productPrice = round2(params.productPrice || 0);
    const downPayment = round2(params.downPayment || 0);
    const principal = round2(
        params.financePrincipal !== undefined && params.financePrincipal !== null && params.financePrincipal !== ''
            ? params.financePrincipal
            : Math.max(0, productPrice - downPayment)
    );
    const interestType = (params.interestType || 'REDUCING').toUpperCase();
    const rateMode = (params.rateMode || 'ANNUAL').toUpperCase();
    const interestRate = round2(params.interestRate || 0);
    const frequency = (params.frequency || 'MONTHLY').toUpperCase();
    const tenure = Math.max(1, parseInt(params.tenure || params.tenureMonths || 1, 10));
    const firstDueDate = params.firstDueDate || addFrequencyDate(params.startDate, 1, frequency === 'CUSTOM' ? 'MONTHLY' : frequency, params.customDueDay);
    const customDueDay = params.customDueDay ? parseInt(params.customDueDay, 10) : null;
    const customDueDates = Array.isArray(params.customDueDates) ? params.customDueDates : null;
    const customAmounts = Array.isArray(params.customAmounts) ? params.customAmounts : null;

    if (downPayment < 0) {
        throw new Error('Down Payment cannot be negative.');
    }
    if (productPrice > 0) {
        const dpCheck = validateDownPayment(productPrice, downPayment);
        if (!dpCheck.valid) {
            throw new Error(dpCheck.error);
        }
    }
    if (principal <= 0) {
        throw new Error('Finance Principal must be greater than 0.');
    }
    if (interestRate < 0) {
        throw new Error('Interest Rate cannot be negative.');
    }
    if (tenure <= 0 || tenure > 360) {
        throw new Error('Tenure must be between 1 and 360 installments.');
    }

    const periodicRate = getPeriodicRate(interestRate, rateMode, frequency === 'CUSTOM' ? 'MONTHLY' : frequency);
    const schedule = [];

    // Helper for due dates
    const getDueDate = (idx) => {
        if (customDueDates && customDueDates[idx] && /^\d{4}-\d{2}-\d{2}$/.test(customDueDates[idx])) {
            return customDueDates[idx];
        }
        return addFrequencyDate(firstDueDate, idx, frequency === 'CUSTOM' ? 'MONTHLY' : frequency, customDueDay);
    };

    // Case 1: Custom variable installment amounts provided
    if (customAmounts && customAmounts.length === tenure) {
        const sanitizedAmts = customAmounts.map(a => round2(a));
        if (sanitizedAmts.some(a => a <= 0)) {
            throw new Error('All variable installment amounts must be greater than 0.');
        }

        if (interestType === 'FLAT') {
            const { years } = getTenureInPeriodsAndYears(tenure, frequency === 'CUSTOM' ? 'MONTHLY' : frequency);
            const annualRatePercent = rateMode === 'MONTHLY' ? interestRate * 12 : interestRate;
            const totalInterest = round2(principal * (annualRatePercent / 100) * years);
            const expectedTotal = round2(principal + totalInterest);
            const sumCustom = round2(sanitizedAmts.reduce((s, a) => s + a, 0));

            // Adjust final row if user didn't match expectedTotal OR keep custom total and recalculate implied interest cleanly
            // Keep proportional principal/interest so sum(principal) === principal exactly!
            let remainingPrincipal = principal;
            let remainingInterest = Math.max(0, round2(sumCustom - principal));
            for (let i = 0; i < tenure; i++) {
                const isLast = i === tenure - 1;
                const totalInst = sanitizedAmts[i];
                let intComp, prinComp;
                if (isLast) {
                    prinComp = round2(remainingPrincipal);
                    intComp = round2(totalInst - prinComp);
                } else {
                    const ratio = sumCustom > 0 ? principal / sumCustom : 1;
                    prinComp = round2(Math.min(remainingPrincipal, totalInst * ratio));
                    intComp = round2(totalInst - prinComp);
                }
                remainingPrincipal = round2(remainingPrincipal - prinComp);
                remainingInterest = round2(remainingInterest - intComp);
                schedule.push({
                    installmentNo: i + 1,
                    dueDate: getDueDate(i),
                    openingPrincipal: round2(remainingPrincipal + prinComp),
                    principalComponent: prinComp,
                    interestComponent: intComp,
                    totalInstallment: totalInst,
                    closingPrincipal: Math.max(0, remainingPrincipal),
                    paidAmount: 0,
                    paidPrincipal: 0,
                    paidInterest: 0,
                    remainingAmount: totalInst,
                    status: 'PENDING'
                });
            }
            const actualTotalPayable = round2(schedule.reduce((s, r) => s + r.totalInstallment, 0));
            const actualTotalInterest = round2(schedule.reduce((s, r) => s + r.interestComponent, 0));
            return {
                interestType,
                rateMode,
                frequency,
                interestRate,
                tenure,
                productPrice,
                downPayment,
                financePrincipal: principal,
                totalInterest: actualTotalInterest,
                totalPayable: actualTotalPayable,
                installmentAmount: schedule[0]?.totalInstallment || 0,
                isVariable: true,
                expectedStandardPayable: expectedTotal,
                schedule
            };
        } else {
            // REDUCING balance with variable installment amounts:
            // Interest accrued each period = round2(balance * periodicRate); rest reduces principal.
            // Final installment settles remaining principal + final period interest.
            let balance = principal;
            for (let i = 0; i < tenure; i++) {
                const isLast = i === tenure - 1;
                const openingPrin = balance;
                const intComp = round2(openingPrin * periodicRate);
                let prinComp, totalInst;

                if (isLast) {
                    prinComp = round2(openingPrin);
                    totalInst = round2(prinComp + intComp);
                } else {
                    totalInst = sanitizedAmts[i];
                    if (totalInst < intComp && i < tenure - 1) {
                        // Still allow variable payment, capitalizing shortfall or warning? Keep interest covered first.
                        prinComp = round2(totalInst - intComp);
                    } else {
                        prinComp = round2(Math.min(openingPrin, totalInst - intComp));
                    }
                    totalInst = round2(prinComp + intComp);
                }
                balance = round2(openingPrin - prinComp);
                schedule.push({
                    installmentNo: i + 1,
                    dueDate: getDueDate(i),
                    openingPrincipal: openingPrin,
                    principalComponent: prinComp,
                    interestComponent: intComp,
                    totalInstallment: totalInst,
                    closingPrincipal: Math.max(0, balance),
                    paidAmount: 0,
                    paidPrincipal: 0,
                    paidInterest: 0,
                    remainingAmount: totalInst,
                    status: 'PENDING'
                });
            }
            const totalPayable = round2(schedule.reduce((s, r) => s + r.totalInstallment, 0));
            const totalInterest = round2(totalPayable - principal);
            return {
                interestType,
                rateMode,
                frequency,
                interestRate,
                tenure,
                productPrice,
                downPayment,
                financePrincipal: principal,
                totalInterest,
                totalPayable,
                installmentAmount: schedule[0]?.totalInstallment || 0,
                isVariable: true,
                schedule
            };
        }
    }

    // Case 2: Standard FLAT Interest Schedule
    if (interestType === 'FLAT') {
        const { years } = getTenureInPeriodsAndYears(tenure, frequency === 'CUSTOM' ? 'MONTHLY' : frequency);
        const annualRatePercent = rateMode === 'MONTHLY' ? interestRate * 12 : interestRate;
        const totalInterest = round2(principal * (annualRatePercent / 100) * years);
        const totalPayable = round2(principal + totalInterest);

        const basePrincipal = round2(principal / tenure);
        const baseInterest = round2(totalInterest / tenure);
        const stdTotal = round2(basePrincipal + baseInterest);

        let remPrincipal = principal;
        let remInterest = totalInterest;

        for (let i = 0; i < tenure; i++) {
            const isLast = i === tenure - 1;
            const openingPrin = remPrincipal;
            const prinComp = isLast ? round2(remPrincipal) : basePrincipal;
            const intComp = isLast ? round2(remInterest) : baseInterest;
            const rowTotal = round2(prinComp + intComp);

            remPrincipal = round2(remPrincipal - prinComp);
            remInterest = round2(remInterest - intComp);

            schedule.push({
                installmentNo: i + 1,
                dueDate: getDueDate(i),
                openingPrincipal: openingPrin,
                principalComponent: prinComp,
                interestComponent: intComp,
                totalInstallment: rowTotal,
                closingPrincipal: Math.max(0, remPrincipal),
                paidAmount: 0,
                paidPrincipal: 0,
                paidInterest: 0,
                remainingAmount: rowTotal,
                status: 'PENDING'
            });
        }

        return {
            interestType,
            rateMode,
            frequency,
            interestRate,
            tenure,
            productPrice,
            downPayment,
            financePrincipal: principal,
            totalInterest: round2(schedule.reduce((s, r) => s + r.interestComponent, 0)),
            totalPayable: round2(schedule.reduce((s, r) => s + r.totalInstallment, 0)),
            installmentAmount: stdTotal,
            isVariable: false,
            schedule
        };
    }

    // Case 3: Standard REDUCING BALANCE Interest Schedule
    let emi;
    if (periodicRate === 0) {
        emi = round2(principal / tenure);
    } else {
        const factor = Math.pow(1 + periodicRate, tenure);
        emi = round2((principal * periodicRate * factor) / (factor - 1));
    }

    let balance = principal;
    for (let i = 0; i < tenure; i++) {
        const isLast = i === tenure - 1;
        const openingPrin = balance;
        const intComp = round2(openingPrin * periodicRate);
        let prinComp, rowTotal;

        if (isLast) {
            prinComp = round2(openingPrin);
            rowTotal = round2(prinComp + intComp);
        } else {
            prinComp = round2(emi - intComp);
            if (prinComp > openingPrin) prinComp = round2(openingPrin);
            rowTotal = round2(prinComp + intComp);
        }

        balance = round2(openingPrin - prinComp);

        schedule.push({
            installmentNo: i + 1,
            dueDate: getDueDate(i),
            openingPrincipal: openingPrin,
            principalComponent: prinComp,
            interestComponent: intComp,
            totalInstallment: rowTotal,
            closingPrincipal: Math.max(0, balance),
            paidAmount: 0,
            paidPrincipal: 0,
            paidInterest: 0,
            remainingAmount: rowTotal,
            status: 'PENDING'
        });
    }

    const totalPayable = round2(schedule.reduce((s, r) => s + r.totalInstallment, 0));
    const totalInterest = round2(schedule.reduce((s, r) => s + r.interestComponent, 0));

    return {
        interestType,
        rateMode,
        frequency,
        interestRate,
        tenure,
        productPrice,
        downPayment,
        financePrincipal: principal,
        totalInterest,
        totalPayable,
        installmentAmount: emi,
        isVariable: false,
        schedule
    };
}

/**
 * Early Settlement / Foreclosure Quote Calculator
 * Computes remaining principal, accrued/remaining interest component, configurable foreclosure fee, and waiver.
 */
export function calculateEarlySettlement(account, installments, options = {}) {
    const unpaidRows = (installments || []).filter(r => round2(r.remainingAmount) > 0.009);
    const outstandingPrincipal = round2(
        unpaidRows.reduce((sum, r) => sum + Math.max(0, round2(r.principalComponent) - round2(r.paidPrincipal || 0)), 0)
    );
    const remainingFutureInterest = round2(
        unpaidRows.reduce((sum, r) => sum + Math.max(0, round2(r.interestComponent) - round2(r.paidInterest || 0)), 0)
    );

    // Pro-rata current overdue/next-due interest can optionally be included
    const includeNextPeriodInterest = options.includeNextPeriodInterest !== false;
    const overdueOrCurrentInt = round2(
        unpaidRows.slice(0, includeNextPeriodInterest ? 1 : 0)
            .reduce((sum, r) => sum + Math.max(0, round2(r.interestComponent) - round2(r.paidInterest || 0)), 0)
    );
    const interestRebate = round2(Math.max(0, remainingFutureInterest - overdueOrCurrentInt));
    const foreclosureFeePercent = round2(options.foreclosureFeePercent || 0);
    const foreclosureFee = round2(outstandingPrincipal * (foreclosureFeePercent / 100));
    const discountAmount = round2(options.discountAmount || 0);

    const settlementPayable = round2(Math.max(0, outstandingPrincipal + overdueOrCurrentInt + foreclosureFee - discountAmount));

    return {
        unpaidInstallmentsCount: unpaidRows.length,
        outstandingPrincipal,
        remainingFutureInterest,
        chargeableInterest: overdueOrCurrentInt,
        interestRebate,
        foreclosureFeePercent,
        foreclosureFee,
        discountAmount,
        settlementPayable
    };
}

/**
 * Allocate an incoming payment across pending installments (FIFO by installmentNo).
 * Proportionally splits each installment's allocation into Principal & Interest so accounting stays exact.
 */
export function allocatePaymentToInstallments(paymentAmount, installments) {
    let remainingToAllocate = round2(paymentAmount);
    if (remainingToAllocate <= 0) {
        throw new Error('Payment amount must be greater than 0.');
    }

    const sorted = [...installments].sort((a, b) => (a.installmentNo || 0) - (b.installmentNo || 0));
    const allocations = [];
    const updatedInstallments = [];

    for (const row of sorted) {
        const remRow = round2(row.remainingAmount);
        if (remRow <= 0.009 || remainingToAllocate <= 0.009) {
            updatedInstallments.push({ ...row });
            continue;
        }

        const alloc = round2(Math.min(remRow, remainingToAllocate));
        const remPrin = Math.max(0, round2(round2(row.principalComponent) - round2(row.paidPrincipal || 0)));
        const remInt = Math.max(0, round2(round2(row.interestComponent) - round2(row.paidInterest || 0)));

        let allocPrin, allocInt;
        if (Math.abs(alloc - remRow) < 0.01) {
            // Exact clearance of this installment: clear exact remainders cleanly
            allocPrin = remPrin;
            allocInt = remInt;
        } else {
            // Partial payment: interest portion first (or proportional). Standard finance applies accrued interest first, then principal.
            allocInt = round2(Math.min(remInt, alloc));
            allocPrin = round2(alloc - allocInt);
            if (allocPrin > remPrin) {
                allocPrin = remPrin;
                allocInt = round2(alloc - allocPrin);
            }
        }

        const newPaidAmount = round2(round2(row.paidAmount || 0) + alloc);
        const newPaidPrin = round2(round2(row.paidPrincipal || 0) + allocPrin);
        const newPaidInt = round2(round2(row.paidInterest || 0) + allocInt);
        const newRemaining = round2(Math.max(0, round2(row.totalInstallment) - newPaidAmount));
        const newStatus = newRemaining <= 0.009 ? 'PAID' : 'PARTIAL';

        allocations.push({
            installmentId: row.id || String(row.installmentNo),
            installmentNo: row.installmentNo,
            allocatedAmount: alloc,
            allocatedPrincipal: allocPrin,
            allocatedInterest: allocInt
        });

        updatedInstallments.push({
            ...row,
            paidAmount: newPaidAmount,
            paidPrincipal: newPaidPrin,
            paidInterest: newPaidInt,
            remainingAmount: newRemaining,
            status: newStatus
        });

        remainingToAllocate = round2(remainingToAllocate - alloc);
    }

    return {
        allocations,
        updatedInstallments,
        unallocatedExcess: remainingToAllocate,
        totalAllocatedPrincipal: round2(allocations.reduce((s, a) => s + a.allocatedPrincipal, 0)),
        totalAllocatedInterest: round2(allocations.reduce((s, a) => s + a.allocatedInterest, 0))
    };
}

/**
 * Compute deterministic borrower risk score (0..100, lower is safer) from external credit bureau inputs,
 * internal shop loan/overdue history, true monthly FOIR burden, down payment, KYC depth, and controls.
 */
export function calculateBorrowerRiskScore(input = {}) {
    const factors = [];
    let score = 15; // baseline risk before bonuses & penalties

    const rawCibil = String(input.cibilScore ?? '').trim();
    const cibilNum = rawCibil === '' ? null : Number(rawCibil);
    const extLoans = Math.max(0, Math.floor(Number(input.externalActiveLoans || 0) || 0));
    const extLoanAmt = round2(Math.max(0, Number(input.externalLoanAmount || 0) || 0));
    const extEmi = round2(Math.max(0, Number(input.externalMonthlyEmi || 0) || 0));

    const intActiveLoans = Math.max(0, Math.floor(Number(input.internalActiveLoans || 0) || 0));
    const intClosedLoans = Math.max(0, Math.floor(Number(input.internalClosedLoans || 0) || 0));
    const intOverdueCount = Math.max(0, Math.floor(Number(input.internalOverdueCount || 0) || 0));
    const intOutstanding = round2(Math.max(0, Number(input.internalOutstanding || 0) || 0));

    const addFactor = (label, delta, tone) => {
        score += delta;
        factors.push({ label, delta, tone: tone || (delta < 0 ? 'good' : (delta >= 20 ? 'risk' : 'warn')) });
    };

    // 1. CIBIL Score
    if (cibilNum !== null && Number.isFinite(cibilNum) && cibilNum > 0) {
        if (cibilNum >= 750) addFactor(`Strong CIBIL (${cibilNum})`, -15, 'good');
        else if (cibilNum >= 700) addFactor(`Good CIBIL (${cibilNum})`, 0, 'good');
        else if (cibilNum >= 650) addFactor(`Fair CIBIL (${cibilNum})`, 12, 'warn');
        else addFactor(`Low CIBIL (${cibilNum})`, 30, 'risk');
    } else {
        addFactor('CIBIL Not Checked / NTC', 6, 'warn');
    }

    // 2. Active Loans & Internal Track Record
    const totalActiveLoans = extLoans + intActiveLoans;
    const totalExposure = round2(extLoanAmt + intOutstanding);
    if (totalActiveLoans === 1) addFactor('1 Active Loan', 8, 'warn');
    else if (totalActiveLoans === 2) addFactor('2 Active Loans', 18, 'warn');
    else if (totalActiveLoans >= 3) addFactor(`${totalActiveLoans} Active Loans`, 30, 'risk');

    if (totalExposure > 200000) addFactor(`High Loan Debt (${formatINR(totalExposure)})`, 10, 'risk');
    else if (totalExposure > 75000) addFactor(`Moderate Debt (${formatINR(totalExposure)})`, 5, 'warn');

    if (intOverdueCount > 0) {
        addFactor(`${intOverdueCount} Shop Overdue EMI(s)`, 35, 'risk');
    } else if (intClosedLoans > 0 && totalActiveLoans === 0) {
        addFactor(`${intClosedLoans} Clean Closed Loan(s)`, -10, 'good');
    } else if (intClosedLoans > 0) {
        addFactor(`${intClosedLoans} Past Loan Closed`, -5, 'good');
    }

    // 3. True Monthly EMI Burden (FOIR)
    const rawInstAmt = round2(Math.max(0, Number(input.installmentAmount || 0) || 0));
    const freq = String(input.frequency || 'MONTHLY').toUpperCase();
    const newMonthlyEmi = freq === 'WEEKLY'
        ? round2(rawInstAmt * 4.33)
        : (freq === 'BIWEEKLY' ? round2(rawInstAmt * 2.167) : (freq === 'QUARTERLY' ? round2(rawInstAmt / 3) : rawInstAmt));
    const totalMonthlyEmi = round2(extEmi + newMonthlyEmi);
    const monthlyIncome = round2(Math.max(0, Number(input.monthlyIncome || 0) || 0));
    const foirPercent = monthlyIncome > 0 ? round2((totalMonthlyEmi / monthlyIncome) * 100) : null;

    if (monthlyIncome <= 0) {
        addFactor('Monthly Income Blank', 10, 'warn');
    } else if (foirPercent > 60) {
        addFactor(`Critical EMI Burden (${foirPercent}% FOIR)`, 35, 'risk');
    } else if (foirPercent > 45) {
        addFactor(`Heavy EMI Burden (${foirPercent}% FOIR)`, 25, 'risk');
    } else if (foirPercent > 30) {
        addFactor(`Moderate EMI Burden (${foirPercent}% FOIR)`, 12, 'warn');
    } else {
        addFactor(`Healthy EMI Burden (${foirPercent}% FOIR)`, 0, 'good');
    }

    // 4. Down Payment %
    const price = round2(Math.max(0, Number(input.productPrice || 0) || 0));
    const dp = round2(Math.max(0, Number(input.downPayment || 0) || 0));
    const dpPercent = price > 0 ? round2((dp / price) * 100) : 0;
    if (price > 0) {
        if (dpPercent >= 50) addFactor(`High DP (${dpPercent}%)`, -5, 'good');
        else if (dpPercent >= 40) addFactor(`Good DP (${dpPercent}%)`, 3, 'good');
        else addFactor(`Minimum Tier DP (${dpPercent}%)`, 10, 'warn');
    }

    // 5. KYC Completeness & Co-Borrower/Guarantor
    if (!input.hasAadhaar) addFactor('Aadhaar Missing', 8, 'warn');
    if (!input.hasPan) addFactor('PAN Missing', 5, 'warn');
    if (!input.hasPassbook) addFactor('Bank Passbook Missing', 4, 'warn');
    if (!input.hasAltMobile) addFactor('Alt Mobile Missing', 4, 'warn');
    if (input.hasGuarantorOrCoBorrower) addFactor('Guarantor / Co-Borrower', -8, 'good');

    // 6. Security Controls & Tenure
    if (input.hasFinancePlan !== false) {
        if (input.autoPayEnabled === false) addFactor('AutoPay Disabled', 10, 'risk');
        if (input.lockerEnabled === false) addFactor('EMI Locker Disabled', 10, 'risk');
        const tenure = Number(input.tenure || 0) || 0;
        if (tenure > 9) addFactor(`Long Tenure (${tenure} EMIs)`, 6, 'warn');
    }

    // 7. Occupation Income Stability
    const occRaw = String(input.occupation || '').trim();
    const occLow = occRaw.toLowerCase();
    if (!occLow) {
        addFactor('Occupation Missing', 5, 'warn');
    } else if (occLow.includes('government') || occLow.includes('govt') || occLow.includes('retired') || occLow.includes('pension')) {
        addFactor(`Stable Income (${occRaw})`, -10, 'good');
    } else if (occLow.includes('private') || occLow.includes('business') || occLow.includes('shopkeeper') || occLow.includes('job')) {
        addFactor(`Regular Occupation (${occRaw})`, -4, 'good');
    } else if (occLow.includes('farmer') || occLow.includes('agri') || occLow.includes('self')) {
        addFactor(`Seasonal / Self Income (${occRaw})`, 4, 'warn');
    } else if (occLow.includes('labour') || occLow.includes('wage') || occLow.includes('driver') || occLow.includes('transport')) {
        addFactor(`Variable Cash Income (${occRaw})`, 10, 'warn');
    } else if (occLow.includes('student') || occLow.includes('homemaker') || occLow.includes('housewife')) {
        addFactor(`Dependent Profile (${occRaw})`, 14, 'risk');
    } else {
        addFactor(`Occupation: ${occRaw}`, 2, 'warn');
    }

    // 8. Distance from Shop (km)
    const rawDist = String(input.shopDistanceKm ?? '').trim();
    const distKm = rawDist === '' ? null : round2(Math.max(0, Number(rawDist) || 0));
    if (distKm !== null && Number.isFinite(distKm)) {
        if (distKm <= 10) addFactor(`Local Area (${distKm} km)`, -5, 'good');
        else if (distKm <= 25) addFactor(`Nearby Area (${distKm} km)`, 4, 'warn');
        else if (distKm <= 50) addFactor(`Far from Shop (${distKm} km)`, 12, 'warn');
        else addFactor(`High Distance (${distKm} km)`, 22, 'risk');
    } else {
        addFactor('Shop Distance Blank', 3, 'warn');
    }

    const finalScore = Math.max(0, Math.min(100, Math.round(score)));
    const level = finalScore >= 61 ? 'HIGH' : (finalScore >= 31 ? 'MEDIUM' : 'LOW');
    const label = level === 'HIGH' ? 'High Risk' : (level === 'MEDIUM' ? 'Medium Risk' : 'Low Risk');

    return {
        score: finalScore,
        level,
        label,
        cibilScore: cibilNum,
        externalActiveLoans: extLoans,
        externalLoanAmount: extLoanAmt,
        externalMonthlyEmi: extEmi,
        shopDistanceKm: distKm,
        occupation: occRaw,
        internalActiveLoans: intActiveLoans,
        internalClosedLoans: intClosedLoans,
        internalOverdueCount: intOverdueCount,
        internalOutstanding: intOutstanding,
        totalActiveLoans,
        totalExposure,
        newMonthlyEmi,
        totalMonthlyEmi,
        monthlyIncome,
        foirPercent,
        dpPercent,
        factors
    };
}
