// emi-agreement.js - Institutional-Grade Multi-Page A4 EMI Finance Agreement PDF & Terms Engine
import { round2 } from './emi-calc.js';

export const AGREEMENT_STATUSES = [
    'GENERATED',
    'PENDING_SIGNATURE',
    'PARTIALLY_SIGNED',
    'FULLY_SIGNED',
    'CANCELLED'
];

export const AGREEMENT_STATUS_LABELS = {
    GENERATED: 'Generated',
    PENDING_SIGNATURE: 'Pending Signature',
    PARTIALLY_SIGNED: 'Partially Signed',
    FULLY_SIGNED: 'Fully Signed',
    CANCELLED: 'Cancelled'
};

let _cachedLogoDataUri = null;
let _logoLoadAttempted = false;
let _brandCache = {
    financeLogoData: '',
    financeSealData: '',
    financeSignatureData: '',
    financeSignatureDataPartner2: '',
    financePhotoDataPartner1: '',
    financePhotoDataPartner2: '',
    partner1Name: 'Parsuram Naik',
    partner2Name: 'Ramesh Kumar Dalai',
    businessPhone2: '7008422103',
    businessWebsite: 'www.dnmobile.com',
    businessEmail: 'business@dnmobilefinance.com'
};

export function setAgreementBrandCache(settings = null) {
    if (!settings || typeof settings !== 'object') return;
    _brandCache = {
        financeLogoData: String(settings.financeLogoData || '').trim(),
        financeSealData: String(settings.financeSealData || '').trim(),
        financeSignatureData: String(settings.financeSignatureData || '').trim(),
        financeSignatureDataPartner2: String(settings.financeSignatureDataPartner2 || '').trim(),
        financePhotoDataPartner1: String(settings.financePhotoDataPartner1 || '').trim(),
        financePhotoDataPartner2: String(settings.financePhotoDataPartner2 || '').trim(),
        partner1Name: String(settings.partner1Name || 'Parsuram Naik').trim(),
        partner2Name: String(settings.partner2Name || 'Ramesh Kumar Dalai').trim(),
        businessPhone2: String(settings.businessPhone2 ?? '7008422103').trim(),
        businessWebsite: String(settings.businessWebsite ?? 'www.dnmobile.com').trim(),
        businessEmail: String(settings.businessEmail ?? 'business@dnmobilefinance.com').trim()
    };
}

function isPartner2PersonName(personName = '', p2Name = '') {
    const val = String(personName || '').trim().toLowerCase();
    if (!val) return false;
    const p2 = String(p2Name || _brandCache.partner2Name || 'Ramesh Kumar Dalai').trim().toLowerCase();
    if (p2 && (val === p2 || val.includes(p2) || p2.includes(val))) return true;
    return val.includes('ramesh') || val.includes('dalai');
}

function formatFinancierPhones(primary = '', secondary = '') {
    const p1 = String(primary || '').trim();
    const p2 = String(secondary || '').trim();
    if (p1 && p2 && !p1.includes(p2)) return `${p1} / ${p2}`;
    return p1 || p2 || '';
}

/**
 * Format currency safely for jsPDF built-in Helvetica font (avoids unsupported Unicode ₹ glyph artifacts)
 */
export function formatPdfINR(val) {
    const n = round2(val || 0);
    const sign = n < 0 ? '-' : '';
    return sign + 'Rs. ' + Math.abs(n).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
}

function toCleanTitleCase(str = '') {
    const raw = String(str || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    const keepUpper = new Set(['DN', 'EMI', 'GST', 'KYC', 'PAN', 'UID', 'UPI', 'OTP', 'IFSC', 'IMEI', 'PDF', 'OSV', 'MRP', 'CGST', 'SGST', 'HSN', 'ABC', 'CGB', 'CRGB']);
    return raw.split(' ').map(w => {
        const bare = w.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
        if (keepUpper.has(bare)) return w.toUpperCase();
        if (/^[a-zA-Z]{1,2}\./.test(w)) return w.toUpperCase();
        return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ');
}

function formatDedupAddress(addr, city, pin) {
    const rawTokens = [addr, city, pin]
        .filter(Boolean)
        .flatMap(v => String(v || '').split(','))
        .map(s => s.replace(/\s+/g, ' ').trim())
        .filter(Boolean);
    const seen = [];
    const seenKeys = new Set();
    for (const tok of rawTokens) {
        const key = tok.toLowerCase();
        if (seenKeys.has(key)) continue;
        // Skip standalone pin/city token if already contained at word boundary inside an earlier segment
        const alreadyContained = seen.some(prev => {
            const pLow = prev.toLowerCase();
            return pLow === key || (key.length >= 4 && new RegExp(`(^|[\\s,-])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[\\s,-])`, 'i').test(pLow));
        });
        if (alreadyContained && rawTokens.filter(t => t.toLowerCase() === key).length >= 1) {
            seenKeys.add(key);
            continue;
        }
        seenKeys.add(key);
        seen.push(tok);
    }
    return seen.join(', ');
}

function dedupBrandModel(brand, model) {
    const b = String(brand || '').trim();
    const m = String(model || '').trim();
    if (b && m && m.toLowerCase().startsWith(b.toLowerCase())) return m;
    return `${b} ${m}`.trim();
}

async function getCompanyLogoDataUri() {
    if (_logoLoadAttempted) return _cachedLogoDataUri;
    _logoLoadAttempted = true;
    if (typeof fetch === 'undefined' || typeof FileReader === 'undefined') return null;
    for (const candidate of ['favicon.png', 'icons/icon-192.png']) {
        try {
            const res = await fetch(candidate);
            if (!res.ok) continue;
            const blob = await res.blob();
            const dataUri = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
            if (dataUri) {
                _cachedLogoDataUri = dataUri;
                return _cachedLogoDataUri;
            }
        } catch {
            // Fall back cleanly if offline or logo unavailable
        }
    }
    return null;
}

/**
 * Build an immutable Agreement Snapshot directly from saved Firestore/DB records.
 * Never recalculates or alters saved financial values.
 */
export function buildAgreementSnapshot({
    account,
    customer,
    product,
    schedule,
    settings,
    agreementNumber,
    agreementDate,
    version = 1,
    actorName = ''
}) {
    if (!account) throw new Error('Saved Finance Account record is required to generate agreement.');
    if (!customer) throw new Error('Saved Customer record is required to generate agreement.');
    if (!product) throw new Error('Saved Product record is required to generate agreement.');
    if (!Array.isArray(schedule) || schedule.length === 0) {
        throw new Error('Saved EMI Schedule is required to generate agreement.');
    }

    const sortedSchedule = [...schedule]
        .sort((a, b) => Number(a.installmentNo || 0) - Number(b.installmentNo || 0))
        .map(row => ({
            installmentNo: Number(row.installmentNo),
            dueDate: String(row.dueDate || ''),
            openingPrincipal: round2(row.openingPrincipal || 0),
            principalComponent: round2(row.principalComponent || 0),
            interestComponent: round2(row.interestComponent || 0),
            totalInstallment: round2(row.totalInstallment || 0),
            closingPrincipal: round2(row.closingPrincipal || 0)
        }));

    const fees = account.fees || {};
    const autoPay = account.autoPay || {};
    const locker = account.locker || {};
    const addressParts = [customer.address, customer.city, customer.pincode].filter(Boolean);

    const resolvedAuthPerson = String(account.authorizedPerson || actorName || account.createdBy || settings?.partner1Name || 'Authorized Signatory').trim();
    const usePartner2Sig = isPartner2PersonName(resolvedAuthPerson, settings?.partner2Name);
    const resolvedSigData = usePartner2Sig
        ? String(settings?.financeSignatureDataPartner2 || _brandCache.financeSignatureDataPartner2 || '').trim()
        : String(settings?.financeSignatureData || _brandCache.financeSignatureData || '').trim();
    const resolvedAuthPhotoData = usePartner2Sig
        ? String(settings?.financePhotoDataPartner2 || _brandCache.financePhotoDataPartner2 || '').trim()
        : String(settings?.financePhotoDataPartner1 || _brandCache.financePhotoDataPartner1 || '').trim();

    return {
        agreementNumber: String(agreementNumber),
        agreementDate: String(agreementDate || account.startDate || ''),
        version: Number(version || 1),
        financier: {
            businessName: String(settings?.businessName || 'BizPerform Electronics & Finance').trim(),
            businessAddress: String(settings?.businessAddress || '').trim(),
            businessPhone: String(settings?.businessPhone || '').trim(),
            businessPhone2: String(settings?.businessPhone2 ?? _brandCache.businessPhone2 ?? '7008422103').trim(),
            businessWebsite: String(settings?.businessWebsite ?? _brandCache.businessWebsite ?? 'www.dnmobile.com').trim(),
            businessEmail: String(settings?.businessEmail ?? _brandCache.businessEmail ?? 'business@dnmobilefinance.com').trim(),
            regNumber: String(settings?.regNumber || '').trim(),
            gstin: String(settings?.gstin || settings?.regNumber || '').trim(),
            gstRate: Number(settings?.gstRate ?? 18),
            authorizedPerson: resolvedAuthPerson,
            partner2Name: String(settings?.partner2Name || _brandCache.partner2Name || 'Ramesh Kumar Dalai').trim(),
            logoData: String(settings?.financeLogoData || _brandCache.financeLogoData || '').trim(),
            sealData: String(settings?.financeSealData || _brandCache.financeSealData || '').trim(),
            signatureData: resolvedSigData,
            signatureDataPartner2: String(settings?.financeSignatureDataPartner2 || _brandCache.financeSignatureDataPartner2 || '').trim(),
            authPhotoData: resolvedAuthPhotoData,
            authPhotoDataPartner2: String(settings?.financePhotoDataPartner2 || _brandCache.financePhotoDataPartner2 || '').trim()
        },
        finance: {
            accountDocId: account.id,
            accountCode: account.accountId,
            startDate: account.startDate,
            firstDueDate: account.firstDueDate || sortedSchedule[0]?.dueDate || '',
            interestType: account.interestType,
            rateMode: account.rateMode,
            interestRate: Number(account.interestRate || 0),
            tenure: Number(account.tenure || sortedSchedule.length),
            frequency: account.frequency || 'MONTHLY',
            productPrice: round2(account.productPrice || 0),
            downPayment: round2(account.downPayment || 0),
            basePrincipal: round2(account.basePrincipal ?? Math.max(0, (account.productPrice || 0) - (account.downPayment || 0))),
            totalFees: round2(account.totalFees || 0),
            fees: {
                documentationFee: round2(fees.documentationFee || 0),
                deviceLockFee: round2(fees.deviceLockFee || 0),
                autoCollectionFee: round2(fees.autoCollectionFee || 0),
                financeProcessingFee: round2(fees.financeProcessingFee || 0),
                totalFees: round2(fees.totalFees || account.totalFees || 0),
                feeTreatment: String(fees.feeTreatment || 'NONE'),
                feePaymentMode: String(fees.feePaymentMode || ''),
                feeOnlineAccount: String(fees.feeOnlineAccount || '')
            },
            financePrincipal: round2(account.financePrincipal || 0),
            totalInterest: round2(account.totalInterest || 0),
            totalPayable: round2(account.totalPayable || 0),
            installmentAmount: round2(account.installmentAmount || sortedSchedule[0]?.totalInstallment || 0),
            isVariable: Boolean(account.isVariable),
            autoPay: {
                enabled: Boolean(autoPay.enabled),
                mandateType: String(autoPay.mandateType || ''),
                accountHolderName: String(autoPay.accountHolderName || ''),
                maskedAccountNumber: String(autoPay.maskedAccountNumber || ''),
                bankIfsc: String(autoPay.bankIfsc || ''),
                upiId: String(autoPay.upiId || ''),
                mandateRef: String(autoPay.mandateRef || ''),
                status: String(autoPay.status || '')
            },
            locker: {
                enabled: Boolean(locker.enabled),
                provider: String(locker.provider || settings?.lockerProvider || 'Safe EMI Locker'),
                deviceId: String(locker.deviceId || product.imei || product.serialNumber || ''),
                status: String(locker.status || 'REGISTERED'),
                autoLockOverdueDays: Number(locker.autoLockOverdueDays ?? settings?.lockerAutoLockOverdueDays ?? 5)
            }
        },
        customer: {
            customerDocId: customer.id,
            customerCode: customer.customerId,
            name: toCleanTitleCase(customer.name || ''),
            mobile: String(customer.mobile || ''),
            altMobile: String(customer.altMobile || ''),
            guardianName: toCleanTitleCase(customer.guardianName || ''),
            occupation: toCleanTitleCase(customer.occupation || ''),
            address: formatDedupAddress(customer.address, customer.city, customer.pincode),
            maskedPan: String(customer.maskedPan || 'Not Provided'),
            maskedAadhaar: String(customer.maskedAadhaar || 'Not Provided'),
            kycRefId: String(customer.kycRefId || ''),
            photoData: String(customer.photoData || ''),
            signatureData: String(customer.signatureData || '')
        },
        product: {
            productDocId: product.id,
            productCode: product.productId,
            category: toCleanTitleCase(product.category || ''),
            brand: toCleanTitleCase(product.brand || ''),
            model: dedupBrandModel(toCleanTitleCase(product.brand || ''), toCleanTitleCase(product.model || '')) === toCleanTitleCase(product.model || '')
                ? toCleanTitleCase(product.model || '')
                : String(product.model || ''),
            imei: String(product.imei || ''),
            serialNumber: String(product.serialNumber || ''),
            invoiceNumber: String(product.invoiceNumber || ''),
            purchaseDate: String(product.purchaseDate || account.startDate || '')
        },
        policy: {
            graceDays: Number(settings?.graceDays ?? 3),
            lateFeePerDay: round2(settings?.lateFeePerDay || 0),
            foreclosureFeePercent: round2(settings?.foreclosureFeePercent ?? 0),
            lockerProvider: String(settings?.lockerProvider || 'Safe EMI Locker'),
            lockerAutoLockOverdueDays: Number(settings?.lockerAutoLockOverdueDays ?? 5)
        },
        parties: {
            coBorrower1: customer.coBorrower1 || account.coBorrower1 || {},
            coBorrower2: customer.coBorrower2 || account.coBorrower2 || {},
            guarantor: customer.guarantor || account.guarantor || {},
            witness1: customer.witness1 || account.witness1 || {},
            witness2: customer.witness2 || account.witness2 || {}
        },
        schedule: sortedSchedule
    };
}

/**
 * 20 Comprehensive Terms & Conditions Clauses grounded strictly in saved settings and Indian law.
 */
export function buildAgreementTermsClauses(snap) {
    const { financier, finance, customer, product, policy } = snap;
    const fName = financier.businessName;
    const feeDesc = finance.totalFees > 0
        ? `Total disclosed fees of ${formatPdfINR(finance.totalFees)} (Documentation: ${formatPdfINR(finance.fees.documentationFee)}, Device security/lock: ${formatPdfINR(finance.fees.deviceLockFee)}, AutoPay setup: ${formatPdfINR(finance.fees.autoCollectionFee)}, Processing: ${formatPdfINR(finance.fees.financeProcessingFee)}) have been disclosed and treated as ${finance.fees.feeTreatment === 'FINANCE' ? 'included in the Finance Principal' : `collected upfront via ${finance.fees.feePaymentMode === 'ONLINE' ? 'authorized online payment (UPI / bank transfer)' : 'cash at the Financier counter'}`}.`
        : 'No additional processing, documentation, or setup fees have been charged for this facility.';

    const lateFeeClause = policy.lateFeePerDay > 0
        ? `A grace period of ${policy.graceDays} calendar day(s) applies from each EMI due date. Beyond the grace period, late payment charges strictly up to ${formatPdfINR(policy.lateFeePerDay)} per day may be assessed only as recorded in the system and permitted under applicable Indian laws.`
        : `A grace period of ${policy.graceDays} calendar day(s) applies from each EMI due date. Currently, no daily late penalty rate is configured; however, overdue reminders and contractual remedies under applicable law shall apply.`;

    const autoPayClause = finance.autoPay.enabled
        ? `The Borrower has authorized an ${finance.autoPay.mandateType === 'ENACH' ? 'eNACH Bank Mandate' : 'UPI AutoPay Mandate'} linked to account ${finance.autoPay.maskedAccountNumber} (${finance.autoPay.accountHolderName}${finance.autoPay.upiId ? `, VPA: ${finance.autoPay.upiId}` : ''}). In case any auto-debit fails due to insufficient funds or technical rejection, the Borrower remains obligated to clear the overdue installment via Cash or authorized Online transfer without imposing arbitrary non-disclosed penalties.`
        : `If the Borrower opts into UPI AutoPay or eNACH at any stage, debits shall occur strictly up to the authorized installment limit under NPCI/RBI mandate guidelines. If an auto-debit fails, the Borrower must immediately settle the due installment manually via Cash or Online payment.`;

    const lockerClause = finance.locker.enabled
        ? `To secure the financed device (${product.brand} ${product.model}, IMEI/ID: ${product.imei || finance.locker.deviceId || 'N/A'}), ${finance.locker.provider} (Device ID: ${finance.locker.deviceId || 'Registered'}) is enabled with the Borrower's explicit consent. If any installment remains unpaid beyond ${policy.lockerAutoLockOverdueDays} day(s) past due date despite notice, the Financier may restrict device usage through the EMI Locker until overdue dues are cleared, in compliance with lawful customer-consented security terms.`
        : `Where device security software is mutually agreed and consented to in writing, device restriction applies strictly upon material payment default after prior intimation.`;

    const foreclosureClause = policy.foreclosureFeePercent > 0
        ? `The Borrower may request early settlement/foreclosure at any time by paying the outstanding principal, accrued current-period interest, and a disclosed foreclosure charge of ${policy.foreclosureFeePercent}% on outstanding principal, upon which remaining unearned future interest shall be rebated.`
        : `The Borrower may foreclose the finance facility early by settling the outstanding principal and accrued current-period interest without foreclosure penalty (0% configured), upon which remaining future interest shall be rebated.`;

    const cityJurisdiction = financier.businessAddress || 'the principal place of business of the Financier';

    return [
        ['1. Purpose of Finance Agreement', `This EMI Finance Agreement is executed on ${snap.agreementDate} between ${fName} ("Financier") and ${customer.name} ("Borrower") solely to finance the purchase of ${product.category} — ${product.brand} ${product.model} (Product ID: ${product.productCode}) for personal/business use as recorded under Finance Account ${finance.accountCode}.`],
        ['2. Customer Payment Obligations', `The Borrower unconditionally promises to repay the Total Payable Amount of ${formatPdfINR(finance.totalPayable)} across ${finance.tenure} ${finance.frequency.toLowerCase()} installment(s) strictly as per the Repayment Schedule attached herein without set-off or unauthorized withholding.`],
        ['3. Down Payment & Financed Amount', `Against the agreed Product Price of ${formatPdfINR(finance.productPrice)}, the Borrower has paid a Down Payment of ${formatPdfINR(finance.downPayment)}, leaving a Base Financed Amount of ${formatPdfINR(finance.basePrincipal)} and total Finance Principal of ${formatPdfINR(finance.financePrincipal)}.`],
        ['4. Interest Calculation Method', `Interest is computed under the ${finance.interestType === 'REDUCING' ? 'Reducing Balance' : 'Flat Interest'} method at ${finance.interestRate}% (${finance.rateMode === 'MONTHLY' ? 'Monthly' : 'Annual'}), resulting in fixed disclosed Total Interest of ${formatPdfINR(finance.totalInterest)}. No unrecorded interest compounding applies.`],
        ['5. Disclosed Processing & Setup Fees', feeDesc],
        ['6. EMI Due Dates & Payment Methods', `Repayment commences on ${finance.firstDueDate} with ${finance.isVariable ? 'custom variable installments' : `standard EMI of ${formatPdfINR(finance.installmentAmount)}`} per period. Valid payments are accepted against official system receipts via cash at the Financier counter or authorized online payment modes (UPI, bank transfer, or AutoPay).`],
        ['7. Late Payment Charges Policy', lateFeeClause],
        ['8. AutoPay / UPI AutoPay / eNACH', autoPayClause],
        ['9. Default & Overdue Procedures', `Non-payment of two consecutive installments or continuous overdue status beyond the grace period constitutes an Event of Default. The Financier may issue written/SMS recall notices, pursue amicable recovery, and enforce contractual rights strictly in accordance with applicable Indian laws.`],
        ['10. Device Security & Locking Policy', lockerClause],
        ['11. Device Unlocking Obligation', `Immediately upon verification of clearance of all overdue installments (or full settlement/closure of Account ${finance.accountCode}), the Financier shall unlock and permanently release any ${policy.lockerProvider} restriction without undue delay.`],
        ['12. Early Repayment & Foreclosure', foreclosureClause],
        ['13. Customer Consent & KYC Declaration', `The Borrower confirms that identity details (Customer ID: ${customer.customerCode}, KYC Ref: ${customer.kycRefId || 'On File'}, PAN: ${customer.maskedPan}, Aadhaar: ${customer.maskedAadhaar}), address, and photograph provided are genuine, true, and belong lawfully to the Borrower.`],
        ['14. Data Privacy & Document Security', `All sensitive KYC numbers and uploaded proofs are encrypted using AES-GCM vault protection and stored confidentially under applicable Indian data protection standards strictly for loan servicing, statutory compliance, and verification.`],
        ['15. Dispute Resolution & Jurisdiction', `Both parties shall first attempt amicable resolution of any dispute within 15 days of written notice. Failing resolution, disputes shall be governed by the laws of India (including the Arbitration and Conciliation Act, 1996, where applicable), subject to exclusive jurisdiction of competent courts at ${cityJurisdiction}.`],
        ['16. Restriction on Sale, Pledge & Transfer', `Until full repayment of Total Payable Amount and formal account closure under Account ${finance.accountCode}, the Borrower shall not sell, pledge, hypothecate, gift, rent, or transfer possession/ownership of the financed product (${product.brand} ${product.model}) to any third party without prior written consent of the Financier.`],
        ['17. Risk of Loss, Theft & Physical Damage', `From delivery onwards, all risk of theft, loss, accidental breakage, or liquid/physical damage to the financed device rests solely with the Borrower. Any theft or damage does not pause, reduce, or extinguish the Borrower's obligation to repay remaining scheduled EMIs on time.`],
        ['18. Change of Address & Contact Intimation', `The Borrower undertakes to notify the Financier in writing or via registered phone/WhatsApp within 7 calendar days of any change in residential address, mobile number, employment/business location, or bank account linked to EMI repayment.`],
        ['19. Severability & Electronic Evidence Validity', `If any provision of this Agreement is found invalid under law, all remaining clauses shall remain binding and enforceable. Digital receipts, AES-GCM encrypted KYC records, audit logs, and system-generated Agreements constitute valid electronic records under the Information Technology Act, 2000.`],
        ['20. Borrower Understanding & Declaration', `The Borrower declares that all financial figures, fees, EMI schedule rows, and Clauses 1 to 20 have been explained in a language understood by the Borrower prior to execution, and the Borrower executes this Agreement voluntarily after receiving a copy.`]
    ];
}

function drawSignatureBox(doc, x, y, w, h, title, lines = [], prefillDate = '') {
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.35);
    doc.roundedRect(x, y, w, h, 1.8, 1.8, 'S');

    // Title strip inside box
    doc.setFillColor(241, 245, 249);
    doc.rect(x + 0.3, y + 0.3, w - 0.6, 6.4, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text(title, x + 2.5, y + 4.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.4);
    doc.setTextColor(51, 65, 85);
    let cy = y + 10.6;
    lines.forEach((ln) => {
        doc.text(ln, x + 2.5, cy);
        cy += 5.0;
    });

    // Dedicated spacious physical pen signature line near bottom
    const sigLineY = y + h - 8.5;
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.25);
    doc.line(x + 2.5, sigLineY, x + w - 28, sigLineY);
    doc.line(x + w - 25, sigLineY, x + w - 2.5, sigLineY);

    doc.setFontSize(7.6);
    doc.setTextColor(100, 116, 139);
    doc.text('Signature (Pen Sign Above)', x + 2.5, sigLineY + 4);
    doc.text('Date', x + w - 25, sigLineY + 4);
    if (prefillDate) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.2);
        doc.setTextColor(15, 23, 42);
        doc.text(String(prefillDate), x + w - 13.75, sigLineY - 1.6, { align: 'center' });
    }
}

function numberToIndianWords(num) {
    const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
    const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seven', 'Eighty', 'Ninety'];
    tens[7] = 'Seventy';
    const twoDigits = (n) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ' ' + ones[n % 10] : ''}`);
    const threeDigits = (n) => {
        if (!n) return '';
        const h = Math.floor(n / 100);
        const r = n % 100;
        return `${h ? ones[h] + ' Hundred' : ''}${h && r ? ' ' : ''}${r ? twoDigits(r) : ''}`;
    };
    const intPart = Math.floor(Math.abs(Number(num) || 0));
    const paise = Math.round((Math.abs(Number(num) || 0) - intPart) * 100);
    if (intPart === 0 && paise === 0) return 'Rupees Zero Only';
    let words = '';
    const crore = Math.floor(intPart / 10000000);
    const lakh = Math.floor((intPart % 10000000) / 100000);
    const thousand = Math.floor((intPart % 100000) / 1000);
    const rest = intPart % 1000;
    if (crore) words += `${twoDigits(crore)} Crore `;
    if (lakh) words += `${twoDigits(lakh)} Lakh `;
    if (thousand) words += `${twoDigits(thousand)} Thousand `;
    if (rest) words += threeDigits(rest);
    words = `Rupees ${words.trim() || 'Zero'}`;
    if (paise > 0) words += ` and ${twoDigits(paise)} Paise`;
    return `${words} Only`;
}

function resolveProductHsn(category = '') {
    const c = String(category || '').toLowerCase();
    if (c.includes('tv') || c.includes('monitor') || c.includes('led')) return '8528';
    if (c.includes('laptop') || c.includes('computer') || c.includes('tablet') || c.includes('pc')) return '8471';
    if (c.includes('fridge') || c.includes('refrigerator')) return '8418';
    if (c.includes('ac') || c.includes('air condition')) return '8415';
    if (c.includes('wash')) return '8450';
    return '8517';
}

function drawInstitutionalBannerHeader(doc, snap, options = {}) {
    const {
        pageWidth,
        margin,
        logoDataUri,
        logoMedia = null,
        badgeLabel = 'OFFICE COPY',
        badgeRgb = [5, 150, 105],
        metaLines = []
    } = options;

    // Clean Light Royal-Blue Corporate Letterhead (no dark black fill; crisp on screen & print)
    doc.setFillColor(239, 246, 255);
    doc.rect(0, 0, pageWidth, 33.5, 'F');
    doc.setFillColor(30, 64, 175);
    doc.rect(0, 0, pageWidth, 2.2, 'F');
    doc.setFillColor(37, 99, 235);
    doc.rect(0, 33.5, pageWidth, 0.9, 'F');

    let textStartX = margin;
    const resolvedLogo = logoMedia || (logoDataUri ? { kind: 'IMAGE', dataUrl: logoDataUri, format: detectPdfImgFmt(logoDataUri), width: 100, height: 100 } : null);
    if (resolvedLogo && resolvedLogo.kind === 'IMAGE' && resolvedLogo.dataUrl) {
        try {
            doc.setFillColor(255, 255, 255);
            doc.setDrawColor(203, 213, 225);
            doc.setLineWidth(0.28);
            doc.roundedRect(margin, 6, 19, 19, 2, 2, 'FD');
            drawAspectImageInside(doc, resolvedLogo, margin + 1.2, 7.2, 16.6, 16.6);
            textStartX = margin + 23;
        } catch {
            // Skip image if unsupported format
        }
    }

    const bannerDisplayName = toCleanTitleCase(snap.financier.businessName || 'DN Mobile Finance');
    doc.setTextColor(30, 58, 138);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14.5);
    doc.text(bannerDisplayName, textStartX, 11.4);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    const gstOrReg = snap.financier.gstin
        ? `GSTIN: ${snap.financier.gstin}`
        : (snap.financier.regNumber ? `Reg: ${snap.financier.regNumber}` : '');
    const phones = formatFinancierPhones(snap.financier.businessPhone, snap.financier.businessPhone2 ?? _brandCache.businessPhone2);
    const webStr = String(snap.financier.businessWebsite ?? _brandCache.businessWebsite ?? '').trim();
    const emailStr = String(snap.financier.businessEmail ?? _brandCache.businessEmail ?? '').trim();

    const line1 = [snap.financier.businessAddress, gstOrReg].filter(Boolean).join('  |  ');
    const line2 = phones ? `Ph: ${phones}` : '';
    const line3 = [webStr ? `Web: ${webStr}` : '', emailStr ? `Email: ${emailStr}` : ''].filter(Boolean).join('  |  ');

    let subY = 16.4;
    [line1, line2, line3].filter(Boolean).forEach((ln) => {
        doc.text(ln, textStartX, subY, { maxWidth: 112 });
        subY += 4.6;
    });

    doc.setFillColor(...badgeRgb);
    doc.roundedRect(pageWidth - margin - 52, 5.2, 52, 7.6, 1.5, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.4);
    doc.text(badgeLabel, pageWidth - margin - 26, 10.3, { align: 'center' });

    doc.setFontSize(8.0);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(30, 41, 59);
    metaLines.forEach((line, idx) => {
        doc.text(line, pageWidth - margin, 17.8 + idx * 4.8, { align: 'right' });
    });
}

function renderCustomerGstBillPage(doc, snap, ctxDims) {
    const { pageWidth, margin, contentWidth, logoDataUri, brand = null, isCustomerCopy = true } = ctxDims;
    const invNo = snap.product.invoiceNumber || `INV-${snap.finance.accountCode}`;
    const invDate = snap.product.purchaseDate || snap.agreementDate;
    const gstRate = Number(snap.financier.gstRate ?? 18);
    const halfRate = round2(gstRate / 2);
    const grossTotal = round2(snap.finance.productPrice || 0);
    const taxableVal = gstRate > 0 ? round2(grossTotal / (1 + gstRate / 100)) : grossTotal;
    const totalTax = round2(grossTotal - taxableVal);
    const cgstAmt = round2(totalTax / 2);
    const sgstAmt = round2(totalTax - cgstAmt);
    const hsnCode = resolveProductHsn(snap.product.category);

    drawInstitutionalBannerHeader(doc, snap, {
        pageWidth,
        margin,
        logoDataUri,
        logoMedia: brand?.logo || null,
        badgeLabel: isCustomerCopy ? 'Tax invoice · Customer copy' : 'Tax invoice · Office copy',
        badgeRgb: isCustomerCopy ? [37, 99, 235] : [5, 150, 105],
        metaLines: [
            `Invoice no: ${invNo}`,
            `Date: ${invDate}  |  Fin: ${snap.finance.accountCode}`,
            `Agr no: ${snap.agreementNumber}`
        ]
    });

    let curY = 40.5;
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.6);
    doc.text('GST tax invoice & retail bill of sale', pageWidth / 2, curY, { align: 'center' });
    curY += 4.3;
    doc.setDrawColor(37, 99, 235);
    doc.setLineWidth(0.6);
    doc.line(margin, curY, pageWidth - margin, curY);
    curY += 4;

    const billTableOpts = {
        margin: { top: 26, bottom: 30, left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 8.6, cellPadding: 2.0, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        headStyles: { fillColor: [30, 58, 138], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.8 }
    };

    const supplierPhones = formatFinancierPhones(snap.financier.businessPhone, snap.financier.businessPhone2 ?? _brandCache.businessPhone2);
    const supplierWeb = String(snap.financier.businessWebsite ?? _brandCache.businessWebsite ?? '').trim();
    const supplierEmail = String(snap.financier.businessEmail ?? _brandCache.businessEmail ?? '').trim();
    const supplierDetails = [
        toCleanTitleCase(snap.financier.businessName),
        snap.financier.businessAddress || 'Principal place of business',
        supplierPhones ? `Phone: ${supplierPhones}` : '',
        [supplierWeb ? `Web: ${supplierWeb}` : '', supplierEmail ? `Email: ${supplierEmail}` : ''].filter(Boolean).join('  |  '),
        snap.financier.gstin ? `GSTIN: ${snap.financier.gstin}` : 'GSTIN: Not set'
    ].filter(Boolean).join('\n');

    const buyerDetails = [
        `${snap.customer.name} (${snap.customer.customerCode})`,
        snap.customer.address || 'Address on KYC record',
        `Mobile: ${snap.customer.mobile}${snap.customer.altMobile ? ' / ' + snap.customer.altMobile : ''}`,
        `PAN: ${snap.customer.maskedPan}  |  UID: ${snap.customer.maskedAadhaar}`
    ].filter(Boolean).join('\n');

    doc.autoTable({
        ...billTableOpts,
        startY: curY,
        head: [['1. Supplier (Sold by)', '2. Buyer / Consignee (Billed to)']],
        body: [
            [supplierDetails, buyerDetails],
            [
                `Invoice no: ${invNo}   |   Date: ${invDate}`,
                `Supply: Intra-state (CGST+SGST) | Agr: ${snap.agreementNumber}`
            ]
        ],
        columnStyles: {
            0: { cellWidth: contentWidth / 2 },
            1: { cellWidth: contentWidth / 2 }
        },
        didParseCell: (data) => {
            if (data.section === 'body' && data.row.index === 1) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.fontSize = 8.0;
            }
        }
    });

    const cleanPrdName = dedupBrandModel(snap.product.brand, snap.product.model);
    const itemDesc = [
        `${cleanPrdName} (${snap.product.category || 'Electronics'})`,
        `Product ID: ${snap.product.productCode}`,
        snap.product.imei ? `IMEI No: ${snap.product.imei}` : '',
        snap.product.serialNumber ? `Serial No: ${snap.product.serialNumber}` : ''
    ].filter(Boolean).join('\n');

    doc.autoTable({
        ...billTableOpts,
        startY: doc.lastAutoTable.finalY + 4.5,
        head: [[
            { content: '3. Itemized product & GST tax summary', colSpan: 8, styles: { fillColor: [30, 58, 138] } }
        ], [
            '#', 'Description of goods & IMEI', 'HSN', 'Qty', 'Taxable value', `CGST (${halfRate}%)`, `SGST (${halfRate}%)`, 'Total incl. GST'
        ]],
        body: [
            [
                '1',
                itemDesc,
                hsnCode,
                '1 Nos',
                formatPdfINR(taxableVal),
                formatPdfINR(cgstAmt),
                formatPdfINR(sgstAmt),
                formatPdfINR(grossTotal)
            ],
            [
                { content: 'Total taxable & GST breakup', colSpan: 4, styles: { fontStyle: 'bold', halign: 'right', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(taxableVal), styles: { fontStyle: 'bold', halign: 'right', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(cgstAmt), styles: { fontStyle: 'bold', halign: 'right', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(sgstAmt), styles: { fontStyle: 'bold', halign: 'right', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(grossTotal), styles: { fontStyle: 'bold', halign: 'right', fillColor: [220, 252, 231], textColor: [5, 150, 105] } }
            ],
            [
                { content: `Amount chargeable (in words): ${numberToIndianWords(grossTotal)}`, colSpan: 8, styles: { fontStyle: 'bold', fillColor: [248, 250, 252], textColor: [15, 23, 42] } }
            ]
        ],
        columnStyles: {
            0: { halign: 'center', cellWidth: 7, fontStyle: 'bold' },
            1: { cellWidth: 47 },
            2: { halign: 'center', cellWidth: 12 },
            3: { halign: 'center', cellWidth: 12 },
            4: { halign: 'right', cellWidth: 27 },
            5: { halign: 'right', cellWidth: 24 },
            6: { halign: 'right', cellWidth: 24 },
            7: { halign: 'right', cellWidth: 29, fontStyle: 'bold' }
        }
    });

    const feeTreatNice = snap.finance.fees.feeTreatment === 'UPFRONT' ? 'Upfront' : (snap.finance.fees.feeTreatment === 'FINANCE' ? 'Financed' : 'None');
    const freqNice = snap.finance.frequency ? snap.finance.frequency.charAt(0).toUpperCase() + snap.finance.frequency.slice(1).toLowerCase() : 'Monthly';
    doc.autoTable({
        ...billTableOpts,
        startY: doc.lastAutoTable.finalY + 4.5,
        head: [['4. Bill settlement & EMI finance mode summary', '', '', '']],
        body: [
            ['Gross invoice value (MRP)', formatPdfINR(grossTotal), 'Down payment paid', formatPdfINR(snap.finance.downPayment)],
            ['Net financed amount', formatPdfINR(snap.finance.basePrincipal), 'Processing & setup fees', `${formatPdfINR(snap.finance.totalFees)} (${feeTreatNice})`],
            ['Total finance principal', formatPdfINR(snap.finance.financePrincipal), 'EMI repayment plan', `${snap.finance.tenure} x ${formatPdfINR(snap.finance.installmentAmount)} (${freqNice})`]
        ],
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = 4;
            if (data.section === 'body' && (data.column.index === 0 || data.column.index === 2)) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.cellWidth = 43;
            }
            if (data.section === 'body' && (data.column.index === 1 || data.column.index === 3)) {
                data.cell.styles.cellWidth = 48;
            }
            if (data.section === 'body' && data.row.index === 2 && data.column.index === 3) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.textColor = [37, 99, 235];
            }
        }
    });

    // Invoice Declaration & Authorized Seller Stamp Block (safely above per-page Customer Sign strip at y=269)
    const declY = Math.min(doc.lastAutoTable.finalY + 4, 221);
    const declLeftW = contentWidth * 0.58;
    const declRightW = contentWidth - declLeftW - 4;
    const declH = 38;

    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(248, 250, 252);
    doc.setLineWidth(0.3);
    doc.roundedRect(margin, declY, declLeftW, declH, 1.5, 1.5, 'FD');
    doc.roundedRect(margin + declLeftW + 4, declY, declRightW, declH, 1.5, 1.5, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.6);
    doc.setTextColor(30, 58, 138);
    doc.text('Tax invoice declaration & warranty note', margin + 3, declY + 5.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.6);
    doc.setTextColor(51, 65, 85);
    const declLines = [
        '1. Certified that the particulars above are true, correct & inclusive of GST.',
        '2. Goods are financed under EMI Agreement ' + snap.agreementNumber + ' (Page 2 onwards).',
        '3. Brand warranty per OEM terms; physical or liquid damage is not covered.',
        '4. Goods received in sealed, good working condition with all accessories.'
    ].join('\n');
    doc.text(doc.splitTextToSize(declLines, declLeftW - 6), margin + 3, declY + 11.2);

    const sx = margin + declLeftW + 4;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.6);
    doc.setTextColor(30, 58, 138);
    doc.text(`For ${toCleanTitleCase(snap.financier.businessName)}`, sx + declRightW / 2, declY + 5.2, { align: 'center', maxWidth: declRightW - 4 });
    drawSealAndSignaturePair(doc, brand?.seal, brand?.signature, sx + 2, declY + 6.5, declRightW - 4, declH - 14.5);
    doc.setDrawColor(100, 116, 139);
    doc.line(sx + 5, declY + declH - 7.5, sx + declRightW - 5, declY + declH - 7.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.6);
    doc.setTextColor(71, 85, 105);
    doc.text('Authorized signatory & seller stamp', sx + declRightW / 2, declY + declH - 3.3, { align: 'center' });
}

function detectPdfImgFmt(dataUri) {
    return String(dataUri || '').toLowerCase().includes('image/png') ? 'PNG' : 'JPEG';
}

function drawAspectImageInside(doc, mediaObj, x, y, boxW, boxH) {
    if (!mediaObj || mediaObj.kind !== 'IMAGE' || !mediaObj.dataUrl || boxW <= 0 || boxH <= 0) return false;
    const scale = Math.min(boxW / (mediaObj.width || boxW), boxH / (mediaObj.height || boxH));
    const drawW = Math.max(2, (mediaObj.width || boxW) * scale);
    const drawH = Math.max(2, (mediaObj.height || boxH) * scale);
    const imgX = x + (boxW - drawW) / 2;
    const imgY = y + (boxH - drawH) / 2;
    doc.addImage(mediaObj.dataUrl, mediaObj.format || detectPdfImgFmt(mediaObj.dataUrl), imgX, imgY, drawW, drawH, undefined, 'FAST');
    return true;
}

function drawSealAndSignaturePair(doc, sealMedia, sigMedia, x, y, w, h) {
    const hasSeal = Boolean(sealMedia && sealMedia.kind === 'IMAGE');
    const hasSig = Boolean(sigMedia && sigMedia.kind === 'IMAGE');
    if (!hasSeal && !hasSig) return;
    try {
        if (hasSeal && hasSig) {
            const sealW = Math.min(w * 0.88, h * 2.8);
            drawAspectImageInside(doc, sealMedia, x + (w - sealW) / 2 - w * 0.03, y, sealW, h);
            drawAspectImageInside(doc, sigMedia, x + w * 0.20, y + h * 0.12, w * 0.78, Math.max(5, h * 0.80));
        } else if (hasSeal) {
            drawAspectImageInside(doc, sealMedia, x, y, w, h);
        } else {
            drawAspectImageInside(doc, sigMedia, x, y + 0.5, w, Math.max(5, h - 1));
        }
    } catch {
        // Skip image gracefully if invalid
    }
}

/**
 * Normalize an image Data URI (resizes oversized scans smoothly; preserves/knocks out white paper background when requested).
 */
async function prepareKycMediaForPdf(rawUri, maxSide = 1200, quality = 0.78, preserveAlpha = false, knockoutWhiteBg = false) {
    const val = String(rawUri || '').trim();
    if (!val || !val.startsWith('data:')) return null;
    if (val.startsWith('data:application/pdf')) {
        return { kind: 'PDF_FILE' };
    }
    if (!val.startsWith('data:image/') || typeof document === 'undefined' || typeof Image === 'undefined') {
        return null;
    }
    return new Promise((resolve) => {
        const img = new Image();
        const timer = setTimeout(() => resolve(null), 5000);
        img.onload = () => {
            clearTimeout(timer);
            try {
                const natW = img.naturalWidth || img.width || 1000;
                const natH = img.naturalHeight || img.height || 630;
                const ratio = Math.min(1, maxSide / Math.max(natW, natH));
                const outW = Math.max(1, Math.round(natW * ratio));
                const outH = Math.max(1, Math.round(natH * ratio));
                const canvas = document.createElement('canvas');
                canvas.width = outW;
                canvas.height = outH;
                const c2d = canvas.getContext('2d');
                const keepPng = knockoutWhiteBg || (preserveAlpha && val.toLowerCase().includes('image/png'));
                if (!keepPng) {
                    c2d.fillStyle = '#ffffff';
                    c2d.fillRect(0, 0, outW, outH);
                }
                c2d.drawImage(img, 0, 0, outW, outH);
                if (knockoutWhiteBg) {
                    const imgData = c2d.getImageData(0, 0, outW, outH);
                    const d = imgData.data;
                    for (let i = 0; i < d.length; i += 4) {
                        const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
                        if (a === 0) continue;
                        const minC = Math.min(r, g, b);
                        if (minC >= 232) {
                            d[i + 3] = 0;
                        } else if (minC > 195) {
                            // Smooth anti-aliased transition at ink edges
                            const fade = Math.round(((232 - minC) / 37) * a);
                            d[i + 3] = Math.min(a, fade);
                        }
                    }
                    c2d.putImageData(imgData, 0, 0);
                }
                resolve({
                    kind: 'IMAGE',
                    format: keepPng ? 'PNG' : 'JPEG',
                    dataUrl: keepPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', quality),
                    width: outW,
                    height: outH
                });
            } catch {
                resolve(null);
            }
        };
        img.onerror = () => {
            clearTimeout(timer);
            resolve(null);
        };
        img.src = val;
    });
}

async function resolvePreparedBrandBundle(snapOrReceipt = null, options = {}) {
    const rawLogo = String(
        options.financeLogoData ||
        snapOrReceipt?.financier?.logoData ||
        snapOrReceipt?.financeLogoData ||
        _brandCache.financeLogoData ||
        ''
    ).trim();
    const rawSeal = String(
        options.financeSealData ||
        snapOrReceipt?.financier?.sealData ||
        snapOrReceipt?.financeSealData ||
        _brandCache.financeSealData ||
        ''
    ).trim();
    const authPersonForSig = snapOrReceipt?.financier?.authorizedPerson || snapOrReceipt?.issuedBy || '';
    const wantsPartner2 = isPartner2PersonName(authPersonForSig, snapOrReceipt?.financier?.partner2Name);
    const rawSig = wantsPartner2
        ? String(
            options.financeSignatureDataPartner2 ||
            _brandCache.financeSignatureDataPartner2 ||
            snapOrReceipt?.financier?.signatureDataPartner2 ||
            ''
        ).trim()
        : String(
            options.financeSignatureData ||
            snapOrReceipt?.financier?.signatureData ||
            snapOrReceipt?.financeSignatureData ||
            _brandCache.financeSignatureData ||
            ''
        ).trim();
    const rawAuthPhoto = wantsPartner2
        ? String(
            options.financePhotoDataPartner2 ||
            _brandCache.financePhotoDataPartner2 ||
            snapOrReceipt?.financier?.authPhotoDataPartner2 ||
            ''
        ).trim()
        : String(
            options.financePhotoDataPartner1 ||
            _brandCache.financePhotoDataPartner1 ||
            snapOrReceipt?.financier?.authPhotoData ||
            ''
        ).trim();

    const rawBorrowerSig = String(
        options.kycDocs?.customerSignatureData ||
        snapOrReceipt?.kycDocs?.customerSignatureData ||
        snapOrReceipt?.customer?.signatureData ||
        ''
    ).trim();

    const fallbackLogoUri = (!rawLogo && options.logoDataUri === undefined)
        ? await getCompanyLogoDataUri()
        : (options.logoDataUri || '');
    const effectiveLogoUri = rawLogo || fallbackLogoUri || '';

    const [logo, seal, signature, authPhoto, borrowerSig] = await Promise.all([
        prepareKycMediaForPdf(effectiveLogoUri, 360, 0.88, true, false),
        prepareKycMediaForPdf(rawSeal, 420, 0.88, true, true),
        prepareKycMediaForPdf(rawSig, 420, 0.88, true, true),
        prepareKycMediaForPdf(rawAuthPhoto, 360, 0.86, false, false),
        prepareKycMediaForPdf(rawBorrowerSig, 420, 0.88, true, true)
    ]);
    return { logo, seal, signature, authPhoto, borrowerSig };
}

async function resolvePreparedKycBundle(kycDocs = null) {
    if (!kycDocs || typeof kycDocs !== 'object') {
        return { pan: null, aadhaarFront: null, aadhaarBack: null, passbook: null };
    }
    const [pan, aadhaarFront, aadhaarBack, passbook] = await Promise.all([
        prepareKycMediaForPdf(kycDocs.idDocData || kycDocs.panDocData || ''),
        prepareKycMediaForPdf(kycDocs.addressDocData || kycDocs.aadhaarFrontData || ''),
        prepareKycMediaForPdf(kycDocs.addressDocBackData || kycDocs.aadhaarBackData || ''),
        prepareKycMediaForPdf(kycDocs.passbookDocData || kycDocs.bankPassbookData || '')
    ]);
    return { pan, aadhaarFront, aadhaarBack, passbook };
}

function drawKycAnnexureHeader(doc, snap, heading, metaLine, ctxDims) {
    const { pageWidth, margin, contentWidth } = ctxDims;
    let y = 24;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.6);
    doc.setTextColor(15, 23, 42);
    doc.text(heading, pageWidth / 2, y + 3.2, { align: 'center' });

    y += 5.8;
    doc.setDrawColor(37, 99, 235);
    doc.setLineWidth(0.55);
    doc.line(margin, y, pageWidth - margin, y);

    y += 3;
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(248, 250, 252);
    doc.setLineWidth(0.28);
    doc.roundedRect(margin, y, contentWidth, 9.5, 1.4, 1.4, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(51, 65, 85);
    doc.text(metaLine, margin + 3.5, y + 6.1, { maxWidth: contentWidth - 7 });
    return y + 12.8;
}

function drawKycDocumentFrame(doc, title, subLabel, mediaObj, x, y, w, h, accentRgb = [5, 150, 105]) {
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(255, 255, 255);
    doc.setLineWidth(0.35);
    doc.roundedRect(x, y, w, h, 2, 2, 'FD');

    // Header strip inside frame
    const headH = 8;
    doc.setFillColor(241, 245, 249);
    doc.rect(x + 0.35, y + 0.35, w - 0.7, headH, 'F');
    doc.setFillColor(...accentRgb);
    doc.rect(x + 0.35, y + 0.35, 2.2, headH, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(15, 23, 42);
    doc.text(title, x + 5, y + 5.5);

    if (subLabel) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.6);
        doc.setTextColor(100, 116, 139);
        doc.text(subLabel, x + w - 4, y + 5.5, { align: 'right' });
    }

    const padX = 5;
    const innerX = x + padX;
    const innerY = y + headH + 3.5;
    const innerW = w - padX * 2;
    const innerH = h - headH - 7;

    if (mediaObj && mediaObj.kind === 'IMAGE' && mediaObj.dataUrl) {
        const scale = Math.min(innerW / (mediaObj.width || innerW), innerH / (mediaObj.height || innerH));
        const drawW = Math.max(10, (mediaObj.width || innerW) * scale);
        const drawH = Math.max(10, (mediaObj.height || innerH) * scale);
        const imgX = innerX + (innerW - drawW) / 2;
        const imgY = innerY + (innerH - drawH) / 2;
        try {
            doc.setDrawColor(226, 232, 240);
            doc.setLineWidth(0.25);
            doc.rect(imgX - 0.4, imgY - 0.4, drawW + 0.8, drawH + 0.8, 'S');
            doc.addImage(mediaObj.dataUrl, mediaObj.format || 'JPEG', imgX, imgY, drawW, drawH, undefined, 'FAST');
            return;
        } catch {
            // Fall through to dashed notice if addImage fails
        }
    }

    doc.setDrawColor(148, 163, 184);
    doc.setFillColor(248, 250, 252);
    doc.setLineWidth(0.3);
    doc.setLineDashPattern([2, 2], 0);
    doc.roundedRect(innerX + 8, innerY + 4, innerW - 16, innerH - 8, 2, 2, 'FD');
    doc.setLineDashPattern([], 0);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(100, 116, 139);
    const msgTitle = mediaObj?.kind === 'PDF_FILE'
        ? 'PDF KYC document stored on file'
        : 'KYC document scan not uploaded';
    doc.text(msgTitle, x + w / 2, innerY + innerH / 2 - 2, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text('Attach self-attested physical photocopy and sign at the bottom of this page.', x + w / 2, innerY + innerH / 2 + 4.5, { align: 'center' });
}

function renderKycAnnexureAadhaarPage(doc, snap, preparedKyc, ctxDims) {
    const { margin, contentWidth, brand = null, isCustomerCopy = false } = ctxDims;
    const startY = drawKycAnnexureHeader(
        doc,
        snap,
        'KYC annexure I — Aadhaar card (Front & back)',
        `Borrower: ${snap.customer.name} (${snap.customer.customerCode})   |   Aadhaar UID: ${snap.customer.maskedAadhaar || 'On File'}   |   Mobile: ${snap.customer.mobile}`,
        ctxDims
    );

    const frameH = 84;
    drawKycDocumentFrame(
        doc,
        '1. Aadhaar card — Front side (Photo & identity)',
        'Address & identity proof · Side 1 of 2',
        preparedKyc?.aadhaarFront || null,
        margin,
        startY,
        contentWidth,
        frameH,
        [16, 185, 129]
    );
    drawKycDocumentFrame(
        doc,
        '2. Aadhaar card — Back side (Address & QR code)',
        'Address & identity proof · Side 2 of 2',
        preparedKyc?.aadhaarBack || null,
        margin,
        startY + frameH + 4,
        contentWidth,
        frameH,
        [16, 185, 129]
    );

    // Self-Attestation & OSV Verification Block on Aadhaar Annexure Page (above sigStripY = 269)
    const boxY = startY + frameH * 2 + 8;
    const boxH = 44;
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(248, 250, 252);
    doc.setLineWidth(0.32);
    doc.roundedRect(margin, boxY, contentWidth, boxH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.6);
    doc.setTextColor(30, 58, 138);
    doc.text('Aadhaar KYC self-attestation & original seen verification (OSV)', margin + 4, boxY + 5.5);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    const aadhaarDecl = `I, ${snap.customer.name}, hereby self-attest that the Aadhaar Card (Front & Back) copies above are true and genuine KYC proof for Finance Account ${snap.finance.accountCode}.`;
    doc.text(doc.splitTextToSize(aadhaarDecl, contentWidth - 8), margin + 4, boxY + 10.2);

    const halfW = (contentWidth - 12) / 2;
    const sigBaseY = boxY + boxH - 7.5;
    drawSealAndSignaturePair(doc, brand?.seal, brand?.signature, margin + 4, boxY + 17.5, halfW - 4, sigBaseY - (boxY + 18));
    if (isCustomerCopy && brand?.borrowerSig?.kind === 'IMAGE') {
        try {
            drawAspectImageInside(doc, brand.borrowerSig, margin + halfW + 10, boxY + 17.5, halfW - 16, sigBaseY - (boxY + 18));
        } catch {}
    }
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.25);
    doc.line(margin + 4, sigBaseY, margin + 4 + halfW - 6, sigBaseY);
    doc.line(margin + halfW + 8, sigBaseY, margin + contentWidth - 4, sigBaseY);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(71, 85, 105);
    doc.text('Financier / OSV verified officer sign & stamp', margin + 4, sigBaseY + 4.3);
    doc.text('Borrower full signature & date (Self-attested)', margin + halfW + 8, sigBaseY + 4.3);
}

function renderKycAnnexurePanPage(doc, snap, preparedKyc, ctxDims) {
    const { margin, contentWidth, brand = null, isCustomerCopy = false } = ctxDims;
    const startY = drawKycAnnexureHeader(
        doc,
        snap,
        'KYC annexure II — PAN card (Identity proof)',
        `Borrower: ${snap.customer.name} (${snap.customer.customerCode})   |   PAN No: ${snap.customer.maskedPan || 'On File'}   |   Agreement: ${snap.agreementNumber}`,
        ctxDims
    );

    const panFrameH = 144;
    drawKycDocumentFrame(
        doc,
        'Permanent account number (PAN card) — Official ID copy',
        `KYC Ref: ${snap.customer.kycRefId || 'On File'}`,
        preparedKyc?.pan || null,
        margin,
        startY,
        contentWidth,
        panFrameH,
        [124, 58, 237]
    );

    // Verification & OSV Declaration Block below PAN Card (safely above y=269 signature strip)
    const boxY = startY + panFrameH + 5;
    const boxH = 62;
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(248, 250, 252);
    doc.setLineWidth(0.32);
    doc.roundedRect(margin, boxY, contentWidth, boxH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(30, 58, 138);
    doc.text('Borrower KYC self-attestation & original seen verification (OSV)', margin + 4, boxY + 6);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.1);
    doc.setTextColor(51, 65, 85);
    const kycDecl = `I, ${snap.customer.name}, hereby certify that the Aadhaar Card (Front & Back) attached on the preceding page and the PAN Card attached above are true, valid and genuine copies of my KYC documents submitted for EMI Finance Account ${snap.finance.accountCode}.`;
    doc.text(doc.splitTextToSize(kycDecl, contentWidth - 8), margin + 4, boxY + 11.5);

    const halfW = (contentWidth - 12) / 2;
    const sigBaseY = boxY + boxH - 10.5;
    drawSealAndSignaturePair(doc, brand?.seal, brand?.signature, margin + 4, boxY + 21.5, halfW - 4, sigBaseY - (boxY + 22));
    if (isCustomerCopy && brand?.borrowerSig?.kind === 'IMAGE') {
        try {
            drawAspectImageInside(doc, brand.borrowerSig, margin + halfW + 10, boxY + 21.5, halfW - 16, sigBaseY - (boxY + 22));
        } catch {}
    }
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.25);
    doc.line(margin + 4, sigBaseY, margin + 4 + halfW - 6, sigBaseY);
    doc.line(margin + halfW + 8, sigBaseY, margin + contentWidth - 4, sigBaseY);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(71, 85, 105);
    doc.text('Financier / OSV verified officer sign & stamp', margin + 4, sigBaseY + 4.5);
    doc.text('Borrower full signature & date (Self-attested)', margin + halfW + 8, sigBaseY + 4.5);
}

function renderKycAnnexurePassbookPage(doc, snap, preparedKyc, ctxDims) {
    const { margin, contentWidth, brand = null, isCustomerCopy = false } = ctxDims;
    const autoPay = snap?.finance?.autoPay || {};
    const bankLine = autoPay.bankName
        ? `${toCleanTitleCase(autoPay.bankName)} (${autoPay.maskedAccountNumber || 'A/C on file'})`
        : (autoPay.maskedAccountNumber || 'Bank passbook / Account proof on file');
    const startY = drawKycAnnexureHeader(
        doc,
        snap,
        'KYC annexure III — Bank passbook (Account proof)',
        `Borrower: ${snap.customer.name} (${snap.customer.customerCode})   |   Bank: ${bankLine}   |   IFSC: ${autoPay.bankIfsc || 'On File'}`,
        ctxDims
    );

    const pbFrameH = 144;
    drawKycDocumentFrame(
        doc,
        'Bank passbook front page / Cancelled cheque copy',
        `Account: ${snap.finance.accountCode}`,
        preparedKyc?.passbook || null,
        margin,
        startY,
        contentWidth,
        pbFrameH,
        [8, 145, 178]
    );

    const boxY = startY + pbFrameH + 5;
    const boxH = 62;
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(248, 250, 252);
    doc.setLineWidth(0.32);
    doc.roundedRect(margin, boxY, contentWidth, boxH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(30, 58, 138);
    doc.text('Bank account & passbook verification declaration', margin + 4, boxY + 6);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.1);
    doc.setTextColor(51, 65, 85);
    const pbDecl = `I, ${snap.customer.name}, hereby confirm that the Bank Passbook / Account Proof attached above belongs to me and is valid for EMI repayment and e-Mandate / NACH verification for Account ${snap.finance.accountCode}.`;
    doc.text(doc.splitTextToSize(pbDecl, contentWidth - 8), margin + 4, boxY + 11.5);

    const halfW = (contentWidth - 12) / 2;
    const sigBaseY = boxY + boxH - 10.5;
    drawSealAndSignaturePair(doc, brand?.seal, brand?.signature, margin + 4, boxY + 21.5, halfW - 4, sigBaseY - (boxY + 22));
    if (isCustomerCopy && brand?.borrowerSig?.kind === 'IMAGE') {
        try {
            drawAspectImageInside(doc, brand.borrowerSig, margin + halfW + 10, boxY + 21.5, halfW - 16, sigBaseY - (boxY + 22));
        } catch {}
    }
    doc.setDrawColor(100, 116, 139);
    doc.setLineWidth(0.25);
    doc.line(margin + 4, sigBaseY, margin + 4 + halfW - 6, sigBaseY);
    doc.line(margin + halfW + 8, sigBaseY, margin + contentWidth - 4, sigBaseY);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    doc.setTextColor(71, 85, 105);
    doc.text('Financier / OSV verified officer sign & stamp', margin + 4, sigBaseY + 4.5);
    doc.text('Borrower full signature & date (Self-attested)', margin + halfW + 8, sigBaseY + 4.5);
}

/**
 * Generate a complete, multi-page A4 PDF for either 'OFFICE COPY' or 'CUSTOMER COPY'.
 */
export async function generateAgreementPdfCopy(rawSnap, copyType = 'OFFICE COPY', options = {}) {
    if (typeof window === 'undefined' || !window.jspdf || !window.jspdf.jsPDF) {
        throw new Error('PDF Engine (jsPDF) is not loaded on this page.');
    }
    const snap = {
        ...rawSnap,
        financier: {
            ...(rawSnap?.financier || {}),
            businessName: toCleanTitleCase(rawSnap?.financier?.businessName || 'DN Mobile Finance'),
            businessAddress: formatDedupAddress(rawSnap?.financier?.businessAddress || '')
        },
        customer: {
            ...(rawSnap?.customer || {}),
            name: toCleanTitleCase(rawSnap?.customer?.name || ''),
            guardianName: toCleanTitleCase(rawSnap?.customer?.guardianName || ''),
            address: formatDedupAddress(rawSnap?.customer?.address || '')
        },
        product: {
            ...(rawSnap?.product || {}),
            category: toCleanTitleCase(rawSnap?.product?.category || ''),
            brand: toCleanTitleCase(rawSnap?.product?.brand || ''),
            model: dedupBrandModel(toCleanTitleCase(rawSnap?.product?.brand || ''), toCleanTitleCase(rawSnap?.product?.model || ''))
        }
    };
    const normalizedCopy = String(copyType).toUpperCase().includes('CUSTOMER') ? 'Customer copy' : 'Office copy';
    const isCustomerCopy = normalizedCopy === 'Customer copy';
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });

    const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
    const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
    const margin = 14;
    const contentWidth = pageWidth - margin * 2;
    const logoDataUri = options.logoDataUri;
    const brand = options.brand || await resolvePreparedBrandBundle(snap, options);
    const preparedKyc = options.preparedKyc || await resolvePreparedKycBundle(options.kycDocs || snap?.kycDocs || null);

    // ---------- PAGE 1 (BOTH OFFICE & CUSTOMER COPIES): OFFICIAL GST TAX INVOICE / RETAIL BILL ----------
    renderCustomerGstBillPage(doc, snap, { pageWidth, pageHeight, margin, contentWidth, logoDataUri, brand, isCustomerCopy });
    doc.addPage();

    // ---------- AGREEMENT HEADER (Page 2 onwards) ----------
    drawInstitutionalBannerHeader(doc, snap, {
        pageWidth,
        margin,
        logoDataUri,
        logoMedia: brand?.logo || null,
        badgeLabel: normalizedCopy,
        badgeRgb: isCustomerCopy ? [37, 99, 235] : [5, 150, 105],
        metaLines: [
            `Agr no: ${snap.agreementNumber}`,
            `Fin a/c: ${snap.finance.accountCode}  |  v${snap.version}`,
            `Date: ${snap.agreementDate}`
        ]
    });

    // Title Banner Below Header
    let curY = 40.5;
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.text('Consumer electronics & mobile EMI finance agreement', pageWidth / 2, curY, { align: 'center' });
    curY += 4.5;
    doc.setDrawColor(37, 99, 235);
    doc.setLineWidth(0.6);
    doc.line(margin, curY, pageWidth - margin, curY);
    curY += 4;

    const tableCommonOpts = {
        margin: { top: 26, bottom: 30, left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 8.6, cellPadding: 2.0, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        headStyles: { fillColor: [30, 58, 138], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.8 }
    };

    const detectPdfImgFmt = (dataUri) => String(dataUri || '').toLowerCase().includes('image/png') ? 'PNG' : 'JPEG';

    // ---------- 1. PARTIES & KYC TABLE (+ BORROWER PASSPORT PHOTO + SIGN BOX INSIDE RIGHT COLUMN) ----------
    const hasBorrowerPhoto = Boolean(snap.customer.photoData && snap.customer.photoData.startsWith('data:image/'));
    const photoColW = hasBorrowerPhoto ? 34 : 0;
    const sec1Cols = hasBorrowerPhoto ? 5 : 4;
    const sec1Body = [
        [
            'Financier name',
            snap.financier.businessName,
            'Agreement number',
            snap.agreementNumber,
            ...(hasBorrowerPhoto ? [{ content: '', rowSpan: 6, styles: { fillColor: [248, 250, 252], cellWidth: photoColW } }] : [])
        ],
        ['Finance account ID', snap.finance.accountCode, 'Agreement date', snap.agreementDate],
        ['Borrower name', `${snap.customer.name} (${snap.customer.customerCode})`, 'Mobile / Alt mobile', `${snap.customer.mobile}${snap.customer.altMobile ? ' / ' + snap.customer.altMobile : ''}`],
        ['Father / Guardian', snap.customer.guardianName || 'N/A', 'KYC reference ID', snap.customer.kycRefId || 'On file'],
        ['Masked PAN no.', snap.customer.maskedPan || 'N/A', 'Masked Aadhaar UID', snap.customer.maskedAadhaar || 'N/A'],
        ['Full address', { content: snap.customer.address || 'N/A', colSpan: 3 }, '', '']
    ];

    doc.autoTable({
        ...tableCommonOpts,
        startY: curY,
        head: [[
            '1. Financier & borrower (Customer KYC) details',
            '',
            '',
            '',
            ...(hasBorrowerPhoto ? [''] : [])
        ]],
        body: sec1Body,
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = sec1Cols;
            if (data.section === 'body' && data.column.index === 0) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.cellWidth = hasBorrowerPhoto ? 31 : 37;
            }
            if (data.section === 'body' && data.column.index === 2 && data.row.index !== 5) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.cellWidth = hasBorrowerPhoto ? 31 : 37;
            }
            if (hasBorrowerPhoto && data.section === 'body' && data.column.index === 1 && data.row.index !== 5) {
                data.cell.styles.cellWidth = 44;
            }
            if (hasBorrowerPhoto && data.section === 'body' && data.column.index === 3 && data.row.index !== 5) {
                data.cell.styles.cellWidth = 42;
            }
        },
        didDrawCell: (data) => {
            if (hasBorrowerPhoto && data.section === 'body' && data.row.index === 0 && data.column.index === 4) {
                const cell = data.cell;
                const innerPad = 1.6;
                const frameW = Math.min(cell.width - innerPad * 2, 30.8);
                const signAreaH = 11.2;
                const gap = 1.5;
                const availH = Math.max(30, cell.height - innerPad * 2);
                const frameH = Math.min(34, Math.max(20, availH - signAreaH - gap));
                const totalBlockH = frameH + gap + signAreaH;
                const fx = cell.x + (cell.width - frameW) / 2;
                const fy = cell.y + Math.max(innerPad, (cell.height - totalBlockH) / 2);

                doc.setDrawColor(148, 163, 184);
                doc.setFillColor(255, 255, 255);
                doc.setLineWidth(0.32);
                doc.roundedRect(fx, fy, frameW, frameH, 1.3, 1.3, 'FD');
                try {
                    doc.addImage(
                        snap.customer.photoData,
                        detectPdfImgFmt(snap.customer.photoData),
                        fx + 1.0,
                        fy + 1.0,
                        frameW - 2.0,
                        Math.max(12, frameH - 6.0)
                    );
                } catch {
                    // Skip invalid image data safely
                }
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(6.5);
                doc.setTextColor(30, 58, 138);
                doc.text('Borrower photo', fx + frameW / 2, fy + frameH - 1.6, { align: 'center' });

                // Customer signature box directly below Borrower photo (auto-signed on Customer Copy only; blank wet-ink on Office Copy)
                const sy = fy + frameH + gap;
                doc.setDrawColor(148, 163, 184);
                doc.setFillColor(255, 255, 255);
                doc.setLineWidth(0.3);
                doc.roundedRect(fx, sy, frameW, signAreaH, 1.2, 1.2, 'FD');
                if (isCustomerCopy && brand?.borrowerSig?.kind === 'IMAGE') {
                    try {
                        drawAspectImageInside(doc, brand.borrowerSig, fx + 2.2, sy + 0.8, frameW - 4.4, signAreaH - 5.0);
                    } catch {}
                }
                doc.setDrawColor(100, 116, 139);
                doc.setLineWidth(0.22);
                doc.line(fx + 2.2, sy + signAreaH - 3.8, fx + frameW - 2.2, sy + signAreaH - 3.8);
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(6.1);
                doc.setTextColor(71, 85, 105);
                doc.text('Customer sign', fx + frameW / 2, sy + signAreaH - 1.2, { align: 'center' });
            }
        }
    });

    const afterSec1Y = doc.lastAutoTable.finalY;

    // ---------- 2. PRODUCT & SECURITY LOCKER DETAILS ----------
    const cleanSec2Prd = dedupBrandModel(snap.product.brand, snap.product.model);
    doc.autoTable({
        ...tableCommonOpts,
        startY: afterSec1Y + 4,
        head: [['2. Financed product & device security details', '', '', '']],
        body: [
            ['Product ID & category', `${snap.product.productCode} — ${snap.product.category}`, 'Brand & model', cleanSec2Prd],
            ['IMEI number', snap.product.imei || 'N/A', 'Serial number', snap.product.serialNumber || 'N/A'],
            ['Invoice number', snap.product.invoiceNumber || 'N/A', 'Invoice / purchase date', snap.product.purchaseDate || snap.finance.startDate],
            [
                'Device locker policy',
                snap.finance.locker.enabled
                    ? `${snap.finance.locker.provider} (${toCleanTitleCase(snap.finance.locker.status)})`
                    : 'Not enabled',
                'Locker device / key ID',
                snap.finance.locker.enabled ? (snap.finance.locker.deviceId || snap.product.imei || 'Registered') : 'N/A'
            ]
        ],
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = 4;
            if (data.section === 'body' && (data.column.index === 0 || data.column.index === 2)) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.cellWidth = 40;
            }
        }
    });

    // ---------- 3. FINANCIAL BREAKDOWN & AUTOPAY ----------
    const apSummary = snap.finance.autoPay.enabled
        ? `${snap.finance.autoPay.mandateType === 'ENACH' ? 'eNACH' : 'UPI AutoPay'} | ${toCleanTitleCase(snap.finance.autoPay.accountHolderName)} | A/C: ${snap.finance.autoPay.maskedAccountNumber}${snap.finance.autoPay.upiId ? ` | VPA: ${snap.finance.autoPay.upiId}` : ''}`
        : 'Not configured (Manual cash / online EMI collection)';

    const feeTreatNice3 = snap.finance.fees.feeTreatment === 'UPFRONT' ? 'Upfront' : (snap.finance.fees.feeTreatment === 'FINANCE' ? 'Financed' : 'None');
    const feeTotalLine = snap.finance.totalFees > 0
        ? `${formatPdfINR(snap.finance.totalFees)} (${feeTreatNice3})`
        : `${formatPdfINR(0)} (None)`;

    const intTypeDisp = snap.finance.interestType === 'REDUCING' ? 'Reducing' : 'Flat';
    const rateModeDisp = snap.finance.rateMode === 'MONTHLY' ? 'Monthly' : 'Annual';
    const freqDisp = toCleanTitleCase(snap.finance.frequency || 'Monthly');

    doc.autoTable({
        ...tableCommonOpts,
        startY: doc.lastAutoTable.finalY + 4,
        head: [['3. Complete financial breakdown & mandate summary', '', '', '']],
        body: [
            ['Product price', formatPdfINR(snap.finance.productPrice), 'Down payment', formatPdfINR(snap.finance.downPayment)],
            ['Net financed (base)', formatPdfINR(snap.finance.basePrincipal), 'Total processing fees', feeTotalLine],
            ['Documentation fee', formatPdfINR(snap.finance.fees.documentationFee), 'Mobile lock / security', formatPdfINR(snap.finance.fees.deviceLockFee)],
            ['AutoPay setup fee', formatPdfINR(snap.finance.fees.autoCollectionFee), 'Finance processing fee', formatPdfINR(snap.finance.fees.financeProcessingFee)],
            ['Finance principal', formatPdfINR(snap.finance.financePrincipal), 'Interest method & rate', `${intTypeDisp} @ ${snap.finance.interestRate}% (${rateModeDisp})`],
            ['Total interest payable', formatPdfINR(snap.finance.totalInterest), 'Total payable amount', formatPdfINR(snap.finance.totalPayable)],
            ['No. of installments', `${snap.finance.tenure} (${freqDisp})`, 'Standard EMI amount', `${formatPdfINR(snap.finance.installmentAmount)}${snap.finance.isVariable ? ' (Variable)' : ''}`],
            ['First EMI due date', snap.finance.firstDueDate, 'Foreclosure / late rule', `Foreclosure: ${snap.policy.foreclosureFeePercent}% | Grace: ${snap.policy.graceDays}d`],
            ['AutoPay mandate', apSummary, '', '']
        ],
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = 4;
            if (data.section === 'body' && data.row.index === 8 && data.column.index === 1) data.cell.colSpan = 3;
            if (data.section === 'body' && (data.column.index === 0 || data.column.index === 2)) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.cellWidth = 40;
            }
            if (data.section === 'body' && data.column.index === 1 && data.row.index !== 8) {
                data.cell.styles.cellWidth = 44;
            }
            if (data.section === 'body' && data.row.index === 5 && data.column.index === 3) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.textColor = [5, 150, 105];
            }
        }
    });

    // ---------- 4. COMPLETE EMI REPAYMENT SCHEDULE ----------
    doc.autoTable({
        ...tableCommonOpts,
        startY: doc.lastAutoTable.finalY + 5,
        showHead: 'everyPage',
        head: [
            [{ content: `4. Complete EMI repayment schedule (${snap.schedule.length} installments)`, colSpan: 6, styles: { fillColor: [30, 58, 138] } }],
            ['EMI #', 'Due date', 'Opening principal', 'Principal part', 'Interest part', 'Total installment']
        ],
        body: [
            ...snap.schedule.map(r => [
                `#${r.installmentNo}`,
                r.dueDate,
                formatPdfINR(r.openingPrincipal),
                formatPdfINR(r.principalComponent),
                formatPdfINR(r.interestComponent),
                formatPdfINR(r.totalInstallment)
            ]),
            [
                { content: 'Total', colSpan: 3, styles: { fontStyle: 'bold', halign: 'right', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(snap.finance.financePrincipal), styles: { fontStyle: 'bold', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(snap.finance.totalInterest), styles: { fontStyle: 'bold', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(snap.finance.totalPayable), styles: { fontStyle: 'bold', fillColor: [236, 253, 245], textColor: [5, 150, 105] } }
            ]
        ],
        columnStyles: {
            0: { halign: 'center', cellWidth: 15, fontStyle: 'bold' },
            1: { halign: 'center', cellWidth: 26 },
            2: { halign: 'right', cellWidth: 36 },
            3: { halign: 'right', cellWidth: 34 },
            4: { halign: 'right', cellWidth: 33 },
            5: { halign: 'right', cellWidth: 38, fontStyle: 'bold' }
        }
    });

    // ---------- 5. PROFESSIONAL TERMS & CONDITIONS (CLAUSES 1 TO 20) ----------
    const clauses = buildAgreementTermsClauses(snap);
    doc.autoTable({
        ...tableCommonOpts,
        startY: doc.lastAutoTable.finalY + 5,
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        styles: { ...tableCommonOpts.styles, fontSize: 8.5, cellPadding: 2.0 },
        head: [['5. Agreement terms & conditions (Clauses 1 to 20)', '']],
        body: clauses.map(([title, body]) => [title, body]),
        columnStyles: {
            0: { cellWidth: 54, fontStyle: 'bold', fillColor: [248, 250, 252] },
            1: { cellWidth: contentWidth - 54 }
        },
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = 2;
        }
    });

    // ---------- 6. DEDICATED FINAL EXECUTION & SIGNATURE PAGE ----------
    doc.addPage();
    let sigY = 26;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(`6. Execution & signature page — ${normalizedCopy}`, pageWidth / 2, sigY, { align: 'center' });
    sigY += 4.2;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.4);
    doc.setTextColor(71, 85, 105);
    doc.text(`Agreement no: ${snap.agreementNumber}  |  Account: ${snap.finance.accountCode}  |  Total payable: ${formatPdfINR(snap.finance.totalPayable)}  |  Date: ${snap.agreementDate}`, pageWidth / 2, sigY, { align: 'center' });
    sigY += 5.5;

    // A. CUSTOMER / BORROWER SIGNATURES (4 separate blocks in 2x2 grid)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.4);
    doc.setTextColor(30, 58, 138);
    doc.text('A. Customer / borrower, co-borrowers & guarantor signatures', margin, sigY);
    sigY += 3;

    const drawPartyCornerPhoto = (photoUri, boxX, boxY) => {
        if (!photoUri || !String(photoUri).startsWith('data:image/')) return;
        try {
            doc.setDrawColor(148, 163, 184);
            doc.setFillColor(255, 255, 255);
            doc.setLineWidth(0.25);
            doc.rect(boxX + halfW - 15.5, boxY + 7.2, 13, 15.5, 'FD');
            doc.addImage(photoUri, detectPdfImgFmt(photoUri), boxX + halfW - 15, boxY + 7.7, 12, 14.5);
        } catch {
            // Skip invalid party image safely
        }
    };

    const halfW = (contentWidth - 4) / 2;
    const custBoxH = 38;
    drawSignatureBox(doc, margin, sigY, halfW, custBoxH, '1. Borrower / customer', [
        `Full name: ${snap.customer.name}`,
        `Mobile no: ${snap.customer.mobile} | ID: ${snap.customer.customerCode}`
    ], snap.agreementDate || '');
    if (hasBorrowerPhoto) {
        drawPartyCornerPhoto(snap.customer.photoData, margin, sigY);
    }
    if (isCustomerCopy && brand?.borrowerSig?.kind === 'IMAGE') {
        try {
            drawAspectImageInside(doc, brand.borrowerSig, margin + 4, sigY + 17.5, halfW - 23, 10.0);
        } catch {}
    }
    const parties = snap.parties || {};
    const fmtPartyLines = (p = {}) => [
        `Full name: ${toCleanTitleCase(String(p?.name || '').trim()) || '_______________________'}`,
        `Mobile no (Opt.): ${String(p?.mobile || '').trim() || '_________________'}`
    ];
    drawSignatureBox(doc, margin + halfW + 4, sigY, halfW, custBoxH, '2. Co-borrower 1', fmtPartyLines(parties.coBorrower1), snap.agreementDate || '');
    drawPartyCornerPhoto(parties.coBorrower1?.photoData, margin + halfW + 4, sigY);
    sigY += custBoxH + 3.5;
    drawSignatureBox(doc, margin, sigY, halfW, custBoxH, '3. Co-borrower 2', fmtPartyLines(parties.coBorrower2), snap.agreementDate || '');
    drawPartyCornerPhoto(parties.coBorrower2?.photoData, margin, sigY);
    drawSignatureBox(doc, margin + halfW + 4, sigY, halfW, custBoxH, '4. Guarantor / additional signatory', fmtPartyLines(parties.guarantor), snap.agreementDate || '');
    drawPartyCornerPhoto(parties.guarantor?.photoData, margin + halfW + 4, sigY);
    sigY += custBoxH + 6;

    // B. FINANCIER / AUTHORIZED SIGNATORY + BUSINESS STAMP
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.4);
    doc.setTextColor(30, 58, 138);
    doc.text('B. Financier authorization & official seal / stamp', margin, sigY);
    sigY += 3;

    const finBoxH = 40;
    const finLeftW = contentWidth * 0.63;
    const sealW = contentWidth - finLeftW - 4;
    drawSignatureBox(doc, margin, sigY, finLeftW, finBoxH, `For ${toCleanTitleCase(snap.financier.businessName)}`, [
        `Authorized person: ${toCleanTitleCase(snap.financier.authorizedPerson)}`,
        `Finance account: ${snap.finance.accountCode}   |   Agreement: ${snap.agreementNumber}`
    ], snap.agreementDate || '');
    if (brand?.signature?.kind === 'IMAGE') {
        try {
            drawAspectImageInside(doc, brand.signature, margin + 4, sigY + 18.2, finLeftW - 32, 12.6);
        } catch {
            // Skip signature image if invalid
        }
    }
    if (brand?.authPhoto?.kind === 'IMAGE') {
        try {
            const apW = 15.5;
            const apH = 18.5;
            const apX = margin + finLeftW - apW - 4.5;
            const apY = sigY + 7.2;
            doc.setDrawColor(148, 163, 184);
            doc.setFillColor(255, 255, 255);
            doc.setLineWidth(0.26);
            doc.rect(apX, apY, apW, apH, 'FD');
            drawAspectImageInside(doc, brand.authPhoto, apX + 0.5, apY + 0.5, apW - 1.0, apH - 1.0);
        } catch {
            // Skip authorized person photo if invalid
        }
    }
    // Official Stamp / Seal box (+ Financier signature stamped over seal when both uploaded)
    const sealX = margin + finLeftW + 4;
    doc.setDrawColor(100, 116, 139);
    doc.setLineDashPattern([1.5, 1.5], 0);
    doc.roundedRect(sealX, sigY, sealW, finBoxH, 1.8, 1.8, 'S');
    doc.setLineDashPattern([], 0);
    if (brand?.seal?.kind === 'IMAGE') {
        try {
            drawAspectImageInside(doc, brand.seal, sealX + 2, sigY + 2, sealW - 4, finBoxH - 8);
            if (brand?.signature?.kind === 'IMAGE') {
                drawAspectImageInside(doc, brand.signature, sealX + 4, sigY + 4.5, sealW - 8, finBoxH - 12);
            }
        } catch {
            // Skip seal image if invalid
        }
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.6);
        doc.setTextColor(100, 116, 139);
        doc.text('Business stamp / seal', sealX + sealW / 2, sigY + finBoxH - 3.5, { align: 'center' });
    } else {
        if (brand?.signature?.kind === 'IMAGE') {
            try {
                drawAspectImageInside(doc, brand.signature, sealX + 6, sigY + 6, sealW - 12, finBoxH - 14);
            } catch {}
        }
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.4);
        doc.setTextColor(100, 116, 139);
        doc.text('Business stamp / seal', sealX + sealW / 2, brand?.signature?.kind === 'IMAGE' ? sigY + finBoxH - 3.5 : sigY + finBoxH / 2 + 1, { align: 'center' });
    }
    sigY += finBoxH + 6;

    // C. WITNESS SIGNATURES (2 separate large blocks side-by-side / stacked)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.4);
    doc.setTextColor(30, 58, 138);
    doc.text('C. Independent witness signatures (Two witnesses mandatory)', margin, sigY);
    sigY += 3;

    const witBoxH = 48;
    const fmtWitnessLines = (w = {}) => {
        const wAddr = String(w?.address || '').trim();
        const hasWitPhoto = Boolean(w?.photoData && String(w.photoData).startsWith('data:image/'));
        const maxAddrW = hasWitPhoto ? halfW - 20 : halfW - 6;
        const addrWrapped = wAddr ? doc.splitTextToSize(`Full address: ${wAddr}`, maxAddrW) : [];
        return [
            `Full name: ${toCleanTitleCase(String(w?.name || '').trim()) || '_______________________'}`,
            `Father's name (Opt.): ${toCleanTitleCase(String(w?.fatherName || '').trim()) || '_____________'}`,
            `Mobile: ${String(w?.mobile || '').trim() || '____________'}  PIN: ${String(w?.pin || '').trim() || '_______'}`,
            addrWrapped[0] || 'Full address: ___________________________',
            addrWrapped[1] || (wAddr ? '' : '_______________________________________')
        ].filter(Boolean);
    };
    drawSignatureBox(doc, margin, sigY, halfW, witBoxH, 'Witness 1 details & signature', fmtWitnessLines(parties.witness1), snap.agreementDate || '');
    drawPartyCornerPhoto(parties.witness1?.photoData, margin, sigY);
    drawSignatureBox(doc, margin + halfW + 4, sigY, halfW, witBoxH, 'Witness 2 details & signature', fmtWitnessLines(parties.witness2), snap.agreementDate || '');
    drawPartyCornerPhoto(parties.witness2?.photoData, margin + halfW + 4, sigY);

    // ---------- LAST 3 PAGES: KYC ANNEXURES (AADHAAR, PAN CARD, BANK PASSBOOK) ----------
    doc.addPage();
    renderKycAnnexureAadhaarPage(doc, snap, preparedKyc, { pageWidth, pageHeight, margin, contentWidth, brand, isCustomerCopy });
    doc.addPage();
    renderKycAnnexurePanPage(doc, snap, preparedKyc, { pageWidth, pageHeight, margin, contentWidth, brand, isCustomerCopy });
    doc.addPage();
    renderKycAnnexurePassbookPage(doc, snap, preparedKyc, { pageWidth, pageHeight, margin, contentWidth, brand, isCustomerCopy });

    // ---------- RUNNING HEADER (PAGES AFTER MAIN HEADER) & PER-PAGE SIGN + FOOTER (ALL PAGES 1..N) ----------
    const totalPages = doc.getNumberOfPages();
    const agrFirstPage = 2;
    for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        if (i > agrFirstPage) {
            doc.setFillColor(248, 250, 252);
            doc.rect(0, 0, pageWidth, 20, 'F');
            doc.setDrawColor(203, 213, 225);
            doc.setLineWidth(0.3);
            doc.line(margin, 20, pageWidth - margin, 20);

            doc.setFont('helvetica', 'bold');
            doc.setFontSize(9.0);
            doc.setTextColor(15, 23, 42);
            doc.text(`${toCleanTitleCase(snap.financier.businessName)} — EMI finance agreement`, margin, 8.8);

            doc.setFont('helvetica', 'bold');
            doc.setTextColor(isCustomerCopy ? 37 : 5, isCustomerCopy ? 99 : 150, isCustomerCopy ? 235 : 105);
            doc.text(normalizedCopy, pageWidth - margin, 8.8, { align: 'right' });

            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.2);
            doc.setTextColor(71, 85, 105);
            doc.text(`Agreement no: ${snap.agreementNumber}   |   Borrower: ${snap.customer.name} (${snap.finance.accountCode})`, margin, 15.2);
        }

        // Mandatory Per-Page Borrower Signature & Acknowledgment Strip above Footer (Pages 1..N)
        const sigStripY = pageHeight - 28;
        const sigBoxW = 52;
        const ackTextW = contentWidth - sigBoxW - 3;

        doc.setDrawColor(203, 213, 225);
        doc.setFillColor(248, 250, 252);
        doc.setLineWidth(0.28);
        doc.roundedRect(margin, sigStripY, contentWidth, 12.5, 1.2, 1.2, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.6);
        doc.setTextColor(30, 58, 138);
        doc.text(`Borrower page acknowledgment (Page ${i} of ${totalPages})`, margin + 2.5, sigStripY + 4.3);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.2);
        doc.setTextColor(51, 65, 85);
        const ackTxt = `I, ${snap.customer.name}, confirm that I have read, understood & accepted all clauses on this page.`;
        doc.text(ackTxt, margin + 2.5, sigStripY + 8.6, { maxWidth: ackTextW - 3 });

        const sigX = margin + contentWidth - sigBoxW;
        doc.setDrawColor(148, 163, 184);
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(sigX, sigStripY + 1, sigBoxW - 1.5, 10.5, 1, 1, 'FD');
        if (isCustomerCopy && brand?.borrowerSig?.kind === 'IMAGE') {
            try {
                drawAspectImageInside(doc, brand.borrowerSig, sigX + 4, sigStripY + 1.4, sigBoxW - 9.5, 6.4);
            } catch {}
        }
        doc.setDrawColor(100, 116, 139);
        doc.setLineWidth(0.22);
        doc.line(sigX + 3, sigStripY + 8.1, sigX + sigBoxW - 4.5, sigStripY + 8.1);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.6);
        doc.setTextColor(71, 85, 105);
        doc.text('Customer / Borrower Sign', sigX + (sigBoxW - 1.5) / 2, sigStripY + 10.6, { align: 'center' });

        // Consistent institutional footer on EVERY page
        const footY = pageHeight - 9;
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.3);
        doc.line(margin, footY - 3.8, pageWidth - margin, footY - 3.8);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8.2);
        doc.setTextColor(100, 116, 139);
        const contactLeft = [snap.financier.businessName, snap.financier.businessPhone].filter(Boolean).join(' · ');
        doc.text(contactLeft.slice(0, 56), margin, footY);
        doc.text(`${snap.agreementNumber} (${normalizedCopy})`, pageWidth / 2, footY, { align: 'center' });
        doc.setFont('helvetica', 'bold');
        doc.text(`Page ${i} of ${totalPages}`, pageWidth - margin, footY, { align: 'right' });
    }

    const blob = doc.output('blob');
    const dataUri = doc.output('datauristring');
    const safeTag = normalizedCopy.replace(/\s+/g, '_');
    const filename = `${snap.agreementNumber}_${snap.finance.accountCode}_${safeTag}_v${snap.version}.pdf`;
    return {
        copyType: safeTag,
        label: normalizedCopy,
        filename,
        mimeType: 'application/pdf',
        dataUri,
        blob,
        sizeBytes: blob.size,
        pageCount: totalPages
    };
}

/**
 * Generates both OFFICE COPY and CUSTOMER COPY from the exact same saved snapshot.
 */
export async function generateBothAgreementCopies(snap, options = {}) {
    const brand = options.brand || await resolvePreparedBrandBundle(snap, options);
    const preparedKyc = options.preparedKyc || await resolvePreparedKycBundle(options.kycDocs || snap?.kycDocs || null);
    const officePdf = await generateAgreementPdfCopy(snap, 'OFFICE COPY', { brand, preparedKyc });
    const customerPdf = await generateAgreementPdfCopy(snap, 'CUSTOMER COPY', { brand, preparedKyc });
    return { officePdf, customerPdf };
}

/**
 * Generates an institutional-grade A4 Payment Receipt PDF (same visual standard as Agreements).
 */
export async function generateReceiptPdf(receipt, settings = null) {
    if (!receipt) throw new Error('Receipt record is required.');
    if (!window.jspdf || !window.jspdf.jsPDF) {
        throw new Error('jsPDF library is not loaded.');
    }
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    if (typeof doc.autoTable !== 'function') {
        throw new Error('jsPDF-AutoTable plugin is not loaded.');
    }

    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 13;
    const contentWidth = pageWidth - margin * 2;
    const brand = await resolvePreparedBrandBundle(receipt, {
        financeLogoData: settings?.financeLogoData,
        financeSealData: settings?.financeSealData,
        financeSignatureData: settings?.financeSignatureData,
        financeSignatureDataPartner2: settings?.financeSignatureDataPartner2
    });

    const bizName = String(receipt.businessName || 'BizPerform Electronics & Finance').trim();
    const bizAddress = String(receipt.businessAddress || '').trim();
    const bizPhone = formatFinancierPhones(receipt.businessPhone || '', settings?.businessPhone2 ?? receipt.businessPhone2 ?? _brandCache.businessPhone2);
    const bizWeb = String(settings?.businessWebsite ?? receipt.businessWebsite ?? _brandCache.businessWebsite ?? '').trim();
    const bizEmail = String(settings?.businessEmail ?? receipt.businessEmail ?? _brandCache.businessEmail ?? '').trim();
    const rcptNo = String(receipt.receiptNo || 'RCPT');
    const isForeclosure = Boolean(receipt.isForeclosure);

    // Clean Light Royal-Blue Corporate Header (matching Agreement PDF letterhead)
    doc.setFillColor(239, 246, 255);
    doc.rect(0, 0, pageWidth, 33, 'F');
    doc.setFillColor(30, 64, 175);
    doc.rect(0, 0, pageWidth, 2.2, 'F');
    doc.setFillColor(37, 99, 235);
    doc.rect(0, 33, pageWidth, 0.9, 'F');

    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.28);
    doc.roundedRect(margin, 6, 17, 17, 2, 2, 'FD');
    let logoDrawn = false;
    if (brand?.logo?.kind === 'IMAGE') {
        try {
            logoDrawn = drawAspectImageInside(doc, brand.logo, margin + 1.2, 7.2, 14.6, 14.6);
        } catch {
            logoDrawn = false;
        }
    }
    if (!logoDrawn) {
        doc.setTextColor(37, 99, 235);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.text('BP', margin + 8.5, 15.5, { align: 'center' });
    }

    const titleX = margin + 21;
    doc.setTextColor(30, 58, 138);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14.5);
    doc.text(toCleanTitleCase(bizName), titleX, 11.2, { maxWidth: contentWidth - 74 });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    const rLine1 = formatDedupAddress(bizAddress);
    const rLine2 = bizPhone ? `Ph: ${bizPhone}` : '';
    const rLine3 = [bizWeb ? `Web: ${bizWeb}` : '', bizEmail ? `Email: ${bizEmail}` : ''].filter(Boolean).join('  |  ');
    let rSubY = 16.2;
    [rLine1, rLine2, rLine3].filter(Boolean).forEach((ln) => {
        doc.text(ln, titleX, rSubY, { maxWidth: contentWidth - 76 });
        rSubY += 4.6;
    });

    const badgeFill = isForeclosure ? [217, 119, 6] : [5, 150, 105];
    doc.setFillColor(...badgeFill);
    doc.roundedRect(pageWidth - margin - 48, 5, 48, 7.8, 1.5, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.text(isForeclosure ? 'Foreclosure receipt' : 'Payment receipt', pageWidth - margin - 24, 10.2, { align: 'center' });

    doc.setFontSize(8.4);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(30, 41, 59);
    doc.text(`Rcpt: ${rcptNo}`, pageWidth - margin, 17.6, { align: 'right' });
    doc.text(`Date: ${receipt.paymentDate || '-'}`, pageWidth - margin, 22.4, { align: 'right' });
    doc.text(`A/C: ${receipt.accountCode || '-'}`, pageWidth - margin, 27.2, { align: 'right' });

    // Document Title
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.text(isForeclosure ? 'Official foreclosure & settlement receipt' : 'Official EMI payment receipt', pageWidth / 2, 39.5, { align: 'center' });
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.35);
    doc.line(margin, 42.5, pageWidth - margin, 42.5);

    const drawBanner = (label, yPos) => {
        doc.setFillColor(30, 58, 138);
        doc.rect(margin, yPos, contentWidth, 6.8, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.2);
        doc.text(label, margin + 2.5, yPos + 4.7);
        return yPos + 6.8;
    };

    const modeDisplay = [
        receipt.mode || '-',
        receipt.bankOrUpiName ? `- ${receipt.bankOrUpiName}` : ''
    ].filter(Boolean).join(' ');

    // Section 1: Customer & Transaction Details
    const s1Y = drawBanner('1. Receipt, customer & payment details', 45.5);
    const cleanRcptCustomer = toCleanTitleCase(receipt.customerName || '-') || '-';
    const cleanRcptProduct = dedupBrandModel('', receipt.productName || '-') || String(receipt.productName || '-');
    doc.autoTable({
        startY: s1Y,
        margin: { left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 8.8, cellPadding: 2.4, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        columnStyles: {
            0: { fontStyle: 'bold', cellWidth: 33, fillColor: [248, 250, 252] },
            1: { cellWidth: contentWidth / 2 - 33 },
            2: { fontStyle: 'bold', cellWidth: 33, fillColor: [248, 250, 252] },
            3: { cellWidth: contentWidth / 2 - 33 }
        },
        body: [
            ['Receipt number', rcptNo, 'Payment date', String(receipt.paymentDate || '-')],
            ['Customer name', `${cleanRcptCustomer}${receipt.customerCode ? ` (${receipt.customerCode})` : ''}`, 'Mobile number', String(receipt.customerMobile || '-')],
            ['Finance account', String(receipt.accountCode || '-'), 'Financed product', cleanRcptProduct],
            ['Payment mode', modeDisplay, 'Ref / UTR no.', String(receipt.referenceNo || 'N/A')],
            ['Transaction ID', String(receipt.paymentId || '-'), 'Issued by', toCleanTitleCase(receipt.issuedBy || 'Staff') || 'Staff']
        ]
    });

    let curY = doc.lastAutoTable.finalY + 5;

    // Section 2: Installment Allocation Breakdown
    const allocs = Array.isArray(receipt.allocations) ? receipt.allocations : [];
    const s2Y = drawBanner(`2. Installment allocation breakdown (${allocs.length} ${allocs.length === 1 ? 'entry' : 'entries'})`, curY);
    const allocRows = allocs.length > 0
        ? allocs.map(a => [
            `EMI #${a.installmentNo}`,
            formatPdfINR(a.allocatedPrincipal || 0),
            formatPdfINR(a.allocatedInterest || 0),
            formatPdfINR(a.allocatedAmount || 0)
        ])
        : [[isForeclosure ? 'Full Foreclosure Settlement' : 'Account Payment', formatPdfINR(receipt.allocatedPrincipal || receipt.amount || 0), formatPdfINR(receipt.allocatedInterest || 0), formatPdfINR(receipt.amount || 0)]];

    allocRows.push([
        { content: 'Total received', styles: { fontStyle: 'bold', fillColor: [241, 245, 249], halign: 'right' } },
        { content: formatPdfINR(receipt.allocatedPrincipal ?? allocs.reduce((s, a) => s + Number(a.allocatedPrincipal || 0), 0)), styles: { fontStyle: 'bold', fillColor: [241, 245, 249], halign: 'right' } },
        { content: formatPdfINR(receipt.allocatedInterest ?? allocs.reduce((s, a) => s + Number(a.allocatedInterest || 0), 0)), styles: { fontStyle: 'bold', fillColor: [241, 245, 249], halign: 'right' } },
        { content: formatPdfINR(receipt.amount || 0), styles: { fontStyle: 'bold', fillColor: [220, 252, 231], textColor: [5, 150, 105], halign: 'right' } }
    ]);

    doc.autoTable({
        startY: s2Y,
        margin: { left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 9.0, cellPadding: 2.4, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        headStyles: { fillColor: [30, 58, 138], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 9.0 },
        columnStyles: {
            0: { fontStyle: 'bold', cellWidth: 48 },
            1: { halign: 'right' },
            2: { halign: 'right' },
            3: { halign: 'right', fontStyle: 'bold' }
        },
        head: [['Installment / particulars', 'Principal paid', 'Interest paid', 'Total allocated']],
        body: allocRows
    });

    curY = doc.lastAutoTable.finalY + 5;

    // Section 3: Payment Highlight & Outstanding Summary
    const s3Y = drawBanner('3. Payment summary & remaining loan balance', curY);
    const outAfter = round2(receipt.outstandingAfter || 0);
    doc.autoTable({
        startY: s3Y,
        margin: { left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 9.2, cellPadding: 2.8, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        columnStyles: {
            0: { fontStyle: 'bold', cellWidth: 48, fillColor: [248, 250, 252] },
            1: { halign: 'right', fontStyle: 'bold' },
            2: { fontStyle: 'bold', cellWidth: 52, fillColor: [248, 250, 252] },
            3: { halign: 'right', fontStyle: 'bold' }
        },
        body: [[
            'Total amount paid',
            { content: formatPdfINR(receipt.amount || 0), styles: { fillColor: [220, 252, 231], textColor: [5, 150, 105], fontSize: 10.4 } },
            'Balance after payment',
            { content: outAfter <= 0 ? `${formatPdfINR(0)} (Closed)` : formatPdfINR(outAfter), styles: { fillColor: [239, 246, 255], textColor: [37, 99, 235], fontSize: 10.0 } }
        ]]
    });

    curY = doc.lastAutoTable.finalY + 6;

    // Section 4: Notes & Authorized Receiver Signatory Box
    const leftW = contentWidth * 0.58;
    const rightW = contentWidth - leftW - 4;
    const boxH = 28;
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(margin, curY, leftW, boxH, 1.5, 1.5, 'FD');
    doc.roundedRect(margin + leftW + 4, curY, rightW, boxH, 1.5, 1.5, 'FD');

    doc.setTextColor(30, 58, 138);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('Receipt declaration & note', margin + 3, curY + 5.5);
    doc.setTextColor(71, 85, 105);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    const footerNote = String(receipt.receiptFooter || 'Thank you for your timely EMI payment.').trim();
    doc.text(`${footerNote}\nThis receipt is system-verified against Finance Account ${receipt.accountCode || '-'}.`, margin + 3, curY + 11.5, { maxWidth: leftW - 6 });

    const rx = margin + leftW + 4;
    doc.setTextColor(30, 58, 138);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('Authorized receiver / cashier', rx + 3, curY + 5.5);
    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.text(`Issued By: ${toCleanTitleCase(receipt.issuedBy || 'Staff') || 'Staff'}`, rx + 3, curY + 11);
    drawSealAndSignaturePair(doc, brand?.seal, brand?.signature, rx + 3, curY + 12.2, rightW - 6, 8.8);
    doc.setDrawColor(148, 163, 184);
    doc.line(rx + 3, curY + 21.5, rx + rightW - 3, curY + 21.5);
    doc.setFontSize(7.8);
    doc.setTextColor(100, 116, 139);
    doc.text('Signature / Business Stamp', rx + 3, curY + 25.5);

    // Page Footer
    const totalPages = doc.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        const footY = pageHeight - 8.5;
        doc.setDrawColor(203, 213, 225);
        doc.setLineWidth(0.2);
        doc.line(margin, footY - 3, pageWidth - margin, footY - 3);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(100, 116, 139);
        const leftTxt = [bizName, bizPhone].filter(Boolean).join(' · ');
        doc.text(leftTxt.slice(0, 56), margin, footY);
        doc.text(`${rcptNo} (${receipt.accountCode || '-'})`, pageWidth / 2, footY, { align: 'center' });
        doc.setFont('helvetica', 'bold');
        doc.text(`Page ${i} of ${totalPages}`, pageWidth - margin, footY, { align: 'right' });
    }

    const blob = doc.output('blob');
    const dataUri = doc.output('datauristring');
    return {
        filename: `${rcptNo}_${receipt.accountCode || 'EMI'}.pdf`,
        dataUri,
        blob,
        sizeBytes: blob.size,
        pageCount: totalPages
    };
}

export function triggerDataUriDownload(dataUri, filename) {
    const a = document.createElement('a');
    a.href = dataUri;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
}

export function printPdfDataUri(dataUri, fallbackFilename = 'EMI_Document_Print.pdf') {
    const parts = String(dataUri || '').split(',');
    if (parts.length < 2) throw new Error('Invalid PDF data URI.');
    const mime = parts[0].match(/:(.*?);/)?.[1] || 'application/pdf';
    const bin = atob(parts[1]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const win = window.open(url, '_blank');
    if (win) {
        let printed = false;
        const trigger = () => {
            if (printed) return;
            printed = true;
            try { win.focus(); win.print(); } catch {}
        };
        win.addEventListener('load', trigger);
        setTimeout(trigger, 500);
    } else {
        triggerDataUriDownload(dataUri, fallbackFilename);
    }
}
