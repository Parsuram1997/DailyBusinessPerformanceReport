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

    return {
        agreementNumber: String(agreementNumber),
        agreementDate: String(agreementDate || account.startDate || ''),
        version: Number(version || 1),
        financier: {
            businessName: String(settings?.businessName || 'BizPerform Electronics & Finance').trim(),
            businessAddress: String(settings?.businessAddress || '').trim(),
            businessPhone: String(settings?.businessPhone || '').trim(),
            regNumber: String(settings?.regNumber || '').trim(),
            authorizedPerson: String(actorName || account.createdBy || 'Authorized Signatory').trim()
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
            name: String(customer.name || ''),
            mobile: String(customer.mobile || ''),
            altMobile: String(customer.altMobile || ''),
            guardianName: String(customer.guardianName || ''),
            occupation: String(customer.occupation || ''),
            address: addressParts.join(', '),
            maskedPan: String(customer.maskedPan || 'Not Provided'),
            maskedAadhaar: String(customer.maskedAadhaar || 'Not Provided'),
            kycRefId: String(customer.kycRefId || ''),
            photoData: String(customer.photoData || '')
        },
        product: {
            productDocId: product.id,
            productCode: product.productId,
            category: String(product.category || ''),
            brand: String(product.brand || ''),
            model: String(product.model || ''),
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
        schedule: sortedSchedule
    };
}

/**
 * 16 Comprehensive Terms & Conditions Clauses grounded strictly in saved settings and Indian law.
 */
export function buildAgreementTermsClauses(snap) {
    const { financier, finance, customer, product, policy } = snap;
    const fName = financier.businessName;
    const feeDesc = finance.totalFees > 0
        ? `Total disclosed fees of ${formatPdfINR(finance.totalFees)} (Documentation: ${formatPdfINR(finance.fees.documentationFee)}, Device Security/Lock: ${formatPdfINR(finance.fees.deviceLockFee)}, AutoPay Setup: ${formatPdfINR(finance.fees.autoCollectionFee)}, Processing: ${formatPdfINR(finance.fees.financeProcessingFee)}) have been disclosed and treated as ${finance.fees.feeTreatment === 'FINANCE' ? 'included in the Finance Principal' : `collected upfront via ${finance.fees.feePaymentMode === 'ONLINE' ? (finance.fees.feeOnlineAccount || 'Online') : (finance.fees.feePaymentMode || 'Cash')}`}.`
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
        ['6. EMI Due Dates & Payment Methods', `Repayment commences on ${finance.firstDueDate} with ${finance.isVariable ? 'custom variable installments' : `standard EMI of ${formatPdfINR(finance.installmentAmount)}`} per period. Valid payments are accepted against official system receipts via Cash (linked to Daily Cash Ledger) or authorized Online accounts (${'online(parsu), online(dalai), online(shop)'}).`],
        ['7. Late Payment Charges Policy', lateFeeClause],
        ['8. AutoPay / UPI AutoPay / eNACH', autoPayClause],
        ['9. Default & Overdue Procedures', `Non-payment of two consecutive installments or continuous overdue status beyond the grace period constitutes an Event of Default. The Financier may issue written/SMS recall notices, pursue amicable recovery, and enforce contractual rights strictly in accordance with applicable Indian laws.`],
        ['10. Device Security & Locking Policy', lockerClause],
        ['11. Device Unlocking Obligation', `Immediately upon verification of clearance of all overdue installments (or full settlement/closure of Account ${finance.accountCode}), the Financier shall unlock and permanently release any ${policy.lockerProvider} restriction without undue delay.`],
        ['12. Early Repayment & Foreclosure', foreclosureClause],
        ['13. Customer Consent & KYC Declaration', `The Borrower confirms that identity details (Customer ID: ${customer.customerCode}, KYC Ref: ${customer.kycRefId || 'On File'}, PAN: ${customer.maskedPan}, Aadhaar: ${customer.maskedAadhaar}), address, and photograph provided are genuine, true, and belong lawfully to the Borrower.`],
        ['14. Data Privacy & Document Security', `All sensitive KYC numbers and uploaded proofs are encrypted using AES-GCM vault protection and stored confidentially under applicable Indian data protection standards strictly for loan servicing, statutory compliance, and verification.`],
        ['15. Dispute Resolution & Jurisdiction', `Both parties shall first attempt amicable resolution of any dispute within 15 days of written notice. Failing resolution, disputes shall be governed by the laws of India (including the Arbitration and Conciliation Act, 1996, where applicable), subject to exclusive jurisdiction of competent courts at ${cityJurisdiction}.`],
        ['16. Borrower Understanding & Declaration', `The Borrower declares that all financial figures, fees, EMI schedule rows, and Clauses 1 to 16 have been explained in a language understood by the Borrower prior to execution, and the Borrower executes this Agreement voluntarily after receiving a copy.`]
    ];
}

function drawSignatureBox(doc, x, y, w, h, title, lines = []) {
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
}

/**
 * Generate a complete, multi-page A4 PDF for either 'OFFICE COPY' or 'CUSTOMER COPY'.
 */
export async function generateAgreementPdfCopy(snap, copyType = 'OFFICE COPY', options = {}) {
    if (typeof window === 'undefined' || !window.jspdf || !window.jspdf.jsPDF) {
        throw new Error('PDF Engine (jsPDF) is not loaded on this page.');
    }
    const normalizedCopy = String(copyType).toUpperCase().includes('CUSTOMER') ? 'CUSTOMER COPY' : 'OFFICE COPY';
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });

    const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
    const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
    const margin = 14;
    const contentWidth = pageWidth - margin * 2;
    const logoDataUri = options.logoDataUri !== undefined ? options.logoDataUri : await getCompanyLogoDataUri();

    // ---------- PAGE 1 HEADER ----------
    doc.setFillColor(15, 23, 42); // Deep institutional navy/slate
    doc.rect(0, 0, pageWidth, 32, 'F');

    let textStartX = margin;
    if (logoDataUri) {
        try {
            doc.addImage(logoDataUri, 'PNG', margin, 6, 17, 17);
            textStartX = margin + 21;
        } catch {
            // Skip image if unsupported format
        }
    }

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(snap.financier.businessName.toUpperCase(), textStartX, 12.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(203, 213, 225);
    const headerSub = [
        snap.financier.businessAddress,
        snap.financier.businessPhone ? `Ph: ${snap.financier.businessPhone}` : '',
        snap.financier.regNumber ? `Reg: ${snap.financier.regNumber}` : ''
    ].filter(Boolean).join('  |  ');
    if (headerSub) doc.text(doc.splitTextToSize(headerSub, 108), textStartX, 18);

    // Copy Badge + Document Title Top-Right
    const isCustomerCopy = normalizedCopy === 'CUSTOMER COPY';
    doc.setFillColor(isCustomerCopy ? 37 : 5, isCustomerCopy ? 99 : 150, isCustomerCopy ? 235 : 105);
    doc.roundedRect(pageWidth - margin - 45, 4.5, 45, 8, 1.5, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text(normalizedCopy, pageWidth - margin - 22.5, 9.9, { align: 'center' });

    doc.setFontSize(8.5);
    doc.setTextColor(226, 232, 240);
    doc.text(`AGR NO: ${snap.agreementNumber}`, pageWidth - margin, 17.6, { align: 'right' });
    doc.text(`FIN A/C: ${snap.finance.accountCode}  |  v${snap.version}`, pageWidth - margin, 22.4, { align: 'right' });
    doc.text(`DATE: ${snap.agreementDate}`, pageWidth - margin, 27.2, { align: 'right' });

    // Title Banner Below Header
    let curY = 38.5;
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('CONSUMER ELECTRONICS & MOBILE EMI FINANCE AGREEMENT', pageWidth / 2, curY, { align: 'center' });
    curY += 4.5;
    doc.setDrawColor(37, 99, 235);
    doc.setLineWidth(0.6);
    doc.line(margin, curY, pageWidth - margin, curY);
    curY += 4;

    const tableCommonOpts = {
        margin: { top: 26, bottom: 30, left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 9.4, cellPadding: 2.3, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        headStyles: { fillColor: [30, 58, 138], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 9.5 }
    };

    const detectPdfImgFmt = (dataUri) => String(dataUri || '').toLowerCase().includes('image/png') ? 'PNG' : 'JPEG';

    // ---------- 1. PARTIES & KYC TABLE (+ BORROWER PASSPORT PHOTO INSIDE FULL-WIDTH TABLE) ----------
    const hasBorrowerPhoto = Boolean(snap.customer.photoData && snap.customer.photoData.startsWith('data:image/'));
    const photoColW = hasBorrowerPhoto ? 34 : 0;
    const sec1Cols = hasBorrowerPhoto ? 5 : 4;
    const sec1Body = [
        [
            'Financier Name',
            snap.financier.businessName,
            'Agreement Number',
            snap.agreementNumber,
            ...(hasBorrowerPhoto ? [{ content: '', rowSpan: 5, styles: { fillColor: [248, 250, 252], cellWidth: photoColW } }] : [])
        ],
        ['Financier Contact', `${snap.financier.businessPhone || 'N/A'} | ${snap.financier.businessAddress || 'N/A'}`, 'Finance Account ID', `${snap.finance.accountCode} (${snap.agreementDate})`],
        ['Borrower Name', `${snap.customer.name} (${snap.customer.customerCode})`, 'Mobile / Alt Mobile', `${snap.customer.mobile}${snap.customer.altMobile ? ' / ' + snap.customer.altMobile : ''}`],
        ['Father / Guardian', snap.customer.guardianName || 'N/A', 'KYC Reference ID', snap.customer.kycRefId || 'On File'],
        ['Masked PAN / Aadhaar', `PAN: ${snap.customer.maskedPan}  |  UID: ${snap.customer.maskedAadhaar}`, 'Full Address', snap.customer.address || 'N/A']
    ];

    doc.autoTable({
        ...tableCommonOpts,
        startY: curY,
        head: [[
            '1. FINANCIER & BORROWER (CUSTOMER KYC) DETAILS',
            '',
            '',
            '',
            ...(hasBorrowerPhoto ? [''] : [])
        ]],
        body: sec1Body,
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = sec1Cols;
            if (data.section === 'body' && (data.column.index === 0 || data.column.index === 2)) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.cellWidth = hasBorrowerPhoto ? 31 : 37;
            }
            if (hasBorrowerPhoto && data.section === 'body' && data.column.index === 1) {
                data.cell.styles.cellWidth = 44;
            }
            if (hasBorrowerPhoto && data.section === 'body' && data.column.index === 3) {
                data.cell.styles.cellWidth = 42;
            }
        },
        didDrawCell: (data) => {
            if (hasBorrowerPhoto && data.section === 'body' && data.row.index === 0 && data.column.index === 4) {
                const cell = data.cell;
                const innerPad = 2.0;
                const frameW = Math.min(cell.width - innerPad * 2, 30);
                const frameH = Math.min(cell.height - innerPad * 2, 40);
                const fx = cell.x + (cell.width - frameW) / 2;
                const fy = cell.y + (cell.height - frameH) / 2;

                doc.setDrawColor(148, 163, 184);
                doc.setFillColor(255, 255, 255);
                doc.setLineWidth(0.35);
                doc.roundedRect(fx, fy, frameW, frameH, 1.5, 1.5, 'FD');
                try {
                    doc.addImage(
                        snap.customer.photoData,
                        detectPdfImgFmt(snap.customer.photoData),
                        fx + 1.2,
                        fy + 1.2,
                        frameW - 2.4,
                        Math.max(12, frameH - 7.8)
                    );
                } catch {
                    // Skip invalid image data safely
                }
                doc.setFont('helvetica', 'bold');
                doc.setFontSize(7.2);
                doc.setTextColor(30, 58, 138);
                doc.text('BORROWER PHOTO', fx + frameW / 2, fy + frameH - 2.1, { align: 'center' });
            }
        }
    });

    const afterSec1Y = doc.lastAutoTable.finalY;

    // ---------- 2. PRODUCT & SECURITY LOCKER DETAILS ----------
    doc.autoTable({
        ...tableCommonOpts,
        startY: afterSec1Y + 4,
        head: [['2. FINANCED PRODUCT & DEVICE SECURITY DETAILS', '', '', '']],
        body: [
            ['Product ID & Category', `${snap.product.productCode} — ${snap.product.category}`, 'Brand & Model', `${snap.product.brand} ${snap.product.model}`],
            ['IMEI Number', snap.product.imei || 'N/A', 'Serial Number', snap.product.serialNumber || 'N/A'],
            ['Invoice Number', snap.product.invoiceNumber || 'N/A', 'Invoice / Purchase Date', snap.product.purchaseDate || snap.finance.startDate],
            [
                'Device Locker Policy',
                snap.finance.locker.enabled
                    ? `${snap.finance.locker.provider} (${snap.finance.locker.status})`
                    : 'Not Enabled',
                'Locker Device / Key ID',
                snap.finance.locker.enabled ? (snap.finance.locker.deviceId || snap.product.imei || 'Registered') : 'N/A'
            ]
        ],
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = 4;
            if (data.section === 'body' && (data.column.index === 0 || data.column.index === 2)) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.cellWidth = 39;
            }
        }
    });

    // ---------- 3. FINANCIAL BREAKDOWN & AUTOPAY ----------
    const apSummary = snap.finance.autoPay.enabled
        ? `${snap.finance.autoPay.mandateType === 'ENACH' ? 'eNACH' : 'UPI AutoPay'} | ${snap.finance.autoPay.accountHolderName} | A/C: ${snap.finance.autoPay.maskedAccountNumber}${snap.finance.autoPay.upiId ? ` | VPA: ${snap.finance.autoPay.upiId}` : ''}`
        : 'Not Configured (Manual Cash / Online EMI Collection)';

    const feeLine = snap.finance.totalFees > 0
        ? `${formatPdfINR(snap.finance.totalFees)} [${snap.finance.fees.feeTreatment}] (Doc: ${formatPdfINR(snap.finance.fees.documentationFee)}, Lock: ${formatPdfINR(snap.finance.fees.deviceLockFee)}, AutoPay: ${formatPdfINR(snap.finance.fees.autoCollectionFee)}, Proc: ${formatPdfINR(snap.finance.fees.financeProcessingFee)})`
        : `${formatPdfINR(0)} (None Charged)`;

    doc.autoTable({
        ...tableCommonOpts,
        startY: doc.lastAutoTable.finalY + 4,
        head: [['3. COMPLETE FINANCIAL BREAKDOWN & MANDATE SUMMARY', '', '', '']],
        body: [
            ['Product Price', formatPdfINR(snap.finance.productPrice), 'Down Payment', formatPdfINR(snap.finance.downPayment)],
            ['Net Financed (Base)', formatPdfINR(snap.finance.basePrincipal), 'Total Processing Fees', feeLine],
            ['Finance Principal', formatPdfINR(snap.finance.financePrincipal), 'Interest Method & Rate', `${snap.finance.interestType} @ ${snap.finance.interestRate}% (${snap.finance.rateMode})`],
            ['Total Interest Payable', formatPdfINR(snap.finance.totalInterest), 'Total Payable Amount', formatPdfINR(snap.finance.totalPayable)],
            ['Number of Installments', `${snap.finance.tenure} (${snap.finance.frequency})`, 'Standard EMI Amount', `${formatPdfINR(snap.finance.installmentAmount)}${snap.finance.isVariable ? ' (Variable)' : ''}`],
            ['First EMI Due Date', snap.finance.firstDueDate, 'Foreclosure / Late Rule', `Foreclosure: ${snap.policy.foreclosureFeePercent}% | Grace: ${snap.policy.graceDays}d`],
            ['AutoPay Mandate', apSummary, '', '']
        ],
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = 4;
            if (data.section === 'body' && data.row.index === 6 && data.column.index === 1) data.cell.colSpan = 3;
            if (data.section === 'body' && (data.column.index === 0 || data.column.index === 2)) {
                data.cell.styles.fontStyle = 'bold';
                data.cell.styles.fillColor = [248, 250, 252];
                data.cell.styles.cellWidth = 37;
            }
            if (data.section === 'body' && data.column.index === 1 && data.row.index !== 6) {
                data.cell.styles.cellWidth = 33;
            }
            if (data.section === 'body' && data.row.index === 3 && data.column.index === 3) {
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
            [{ content: `4. COMPLETE EMI REPAYMENT SCHEDULE (${snap.schedule.length} INSTALLMENTS)`, colSpan: 6, styles: { fillColor: [15, 23, 42] } }],
            ['EMI #', 'Due Date', 'Opening Principal', 'Principal Component', 'Interest Component', 'Total Installment']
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
                { content: 'TOTAL', colSpan: 3, styles: { fontStyle: 'bold', halign: 'right', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(snap.finance.financePrincipal), styles: { fontStyle: 'bold', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(snap.finance.totalInterest), styles: { fontStyle: 'bold', fillColor: [241, 245, 249] } },
                { content: formatPdfINR(snap.finance.totalPayable), styles: { fontStyle: 'bold', fillColor: [236, 253, 245], textColor: [5, 150, 105] } }
            ]
        ],
        columnStyles: {
            0: { halign: 'center', cellWidth: 18, fontStyle: 'bold' },
            1: { halign: 'center', cellWidth: 27 },
            2: { halign: 'right' },
            3: { halign: 'right' },
            4: { halign: 'right' },
            5: { halign: 'right', fontStyle: 'bold' }
        }
    });

    // ---------- 5. PROFESSIONAL TERMS & CONDITIONS (CLAUSES 1 TO 16) ----------
    const clauses = buildAgreementTermsClauses(snap);
    doc.autoTable({
        ...tableCommonOpts,
        startY: doc.lastAutoTable.finalY + 5,
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        styles: { ...tableCommonOpts.styles, fontSize: 9.0, cellPadding: 2.3 },
        head: [['5. AGREEMENT TERMS & CONDITIONS (CLAUSES 1 TO 16)', '']],
        body: clauses.map(([title, body]) => [title, body]),
        columnStyles: {
            0: { cellWidth: 50, fontStyle: 'bold', fillColor: [248, 250, 252] },
            1: { cellWidth: contentWidth - 50 }
        },
        didParseCell: (data) => {
            if (data.section === 'head' && data.column.index === 0) data.cell.colSpan = 2;
        }
    });

    // ---------- 6. DEDICATED FINAL EXECUTION & SIGNATURE PAGE ----------
    doc.addPage();
    let sigY = 26;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`6. EXECUTION & SIGNATURE PAGE — ${normalizedCopy}`, pageWidth / 2, sigY, { align: 'center' });
    sigY += 4.2;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(71, 85, 105);
    doc.text(`Agreement No: ${snap.agreementNumber}  |  Account: ${snap.finance.accountCode}  |  Total Payable: ${formatPdfINR(snap.finance.totalPayable)}  |  Date: ${snap.agreementDate}`, pageWidth / 2, sigY, { align: 'center' });
    sigY += 5.5;

    // A. CUSTOMER / BORROWER SIGNATURES (4 separate blocks in 2x2 grid)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.8);
    doc.setTextColor(30, 58, 138);
    doc.text('A. CUSTOMER / BORROWER, CO-BORROWERS & GUARANTOR SIGNATURES', margin, sigY);
    sigY += 3;

    const halfW = (contentWidth - 4) / 2;
    const custBoxH = 38;
    drawSignatureBox(doc, margin, sigY, halfW, custBoxH, '1. BORROWER / CUSTOMER', [
        `Full Name: ${snap.customer.name}`,
        `Mobile No: ${snap.customer.mobile} | ID: ${snap.customer.customerCode}`
    ]);
    if (hasBorrowerPhoto) {
        try {
            doc.setDrawColor(148, 163, 184);
            doc.setLineWidth(0.25);
            doc.rect(margin + halfW - 15.5, sigY + 7.2, 13, 15.5);
            doc.addImage(snap.customer.photoData, detectPdfImgFmt(snap.customer.photoData), margin + halfW - 15, sigY + 7.7, 12, 14.5);
        } catch {
            // Skip invalid image data safely
        }
    }
    drawSignatureBox(doc, margin + halfW + 4, sigY, halfW, custBoxH, '2. CO-BORROWER 1', [
        'Full Name: _____________________________',
        'Mobile No (Opt.): _______________________'
    ]);
    sigY += custBoxH + 3.5;
    drawSignatureBox(doc, margin, sigY, halfW, custBoxH, '3. CO-BORROWER 2', [
        'Full Name: _____________________________',
        'Mobile No (Opt.): _______________________'
    ]);
    drawSignatureBox(doc, margin + halfW + 4, sigY, halfW, custBoxH, '4. GUARANTOR / ADDITIONAL SIGNATORY', [
        'Full Name: _____________________________',
        'Mobile No (Opt.): _______________________'
    ]);
    sigY += custBoxH + 6;

    // B. FINANCIER / AUTHORIZED SIGNATORY + BUSINESS STAMP
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.8);
    doc.setTextColor(30, 58, 138);
    doc.text('B. FINANCIER AUTHORIZATION & OFFICIAL SEAL / STAMP', margin, sigY);
    sigY += 3;

    const finBoxH = 40;
    const finLeftW = contentWidth * 0.63;
    const sealW = contentWidth - finLeftW - 4;
    drawSignatureBox(doc, margin, sigY, finLeftW, finBoxH, `FOR ${snap.financier.businessName.toUpperCase()}`, [
        `Authorized Person Name: ${snap.financier.authorizedPerson}`,
        `Finance Account: ${snap.finance.accountCode}   |   Agreement: ${snap.agreementNumber}`
    ]);
    // Official Stamp / Seal box
    doc.setDrawColor(100, 116, 139);
    doc.setLineDashPattern([1.5, 1.5], 0);
    doc.roundedRect(margin + finLeftW + 4, sigY, sealW, finBoxH, 1.8, 1.8, 'S');
    doc.setLineDashPattern([], 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(100, 116, 139);
    doc.text('BUSINESS STAMP / SEAL', margin + finLeftW + 4 + sealW / 2, sigY + finBoxH / 2 + 1, { align: 'center' });
    sigY += finBoxH + 6;

    // C. WITNESS SIGNATURES (2 separate large blocks side-by-side / stacked)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.8);
    doc.setTextColor(30, 58, 138);
    doc.text('C. INDEPENDENT WITNESS SIGNATURES (TWO WITNESSES MANDATORY)', margin, sigY);
    sigY += 3;

    const witBoxH = 48;
    drawSignatureBox(doc, margin, sigY, halfW, witBoxH, 'WITNESS 1 DETAILS & SIGNATURE', [
        'Full Name: _____________________________',
        "Father's Name (Opt.): ___________________",
        'Mobile: _______________  PIN: ___________',
        'Full Address: ___________________________',
        '_______________________________________'
    ]);
    drawSignatureBox(doc, margin + halfW + 4, sigY, halfW, witBoxH, 'WITNESS 2 DETAILS & SIGNATURE', [
        'Full Name: _____________________________',
        "Father's Name (Opt.): ___________________",
        'Mobile: _______________  PIN: ___________',
        'Full Address: ___________________________',
        '_______________________________________'
    ]);

    // ---------- RUNNING HEADER (PAGES 2..N) & FOOTER (ALL PAGES 1..N) ----------
    const totalPages = doc.getNumberOfPages();
    for (let i = 1; i <= totalPages; i++) {
        doc.setPage(i);
        if (i > 1) {
            doc.setFillColor(248, 250, 252);
            doc.rect(0, 0, pageWidth, 20, 'F');
            doc.setDrawColor(203, 213, 225);
            doc.setLineWidth(0.3);
            doc.line(margin, 20, pageWidth - margin, 20);

            doc.setFont('helvetica', 'bold');
            doc.setFontSize(9.2);
            doc.setTextColor(15, 23, 42);
            doc.text(`${snap.financier.businessName} — EMI FINANCE AGREEMENT`, margin, 8.8);

            doc.setFont('helvetica', 'bold');
            doc.setTextColor(isCustomerCopy ? 37 : 5, isCustomerCopy ? 99 : 150, isCustomerCopy ? 235 : 105);
            doc.text(normalizedCopy, pageWidth - margin, 8.8, { align: 'right' });

            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.4);
            doc.setTextColor(71, 85, 105);
            doc.text(`Agreement No: ${snap.agreementNumber}   |   Borrower: ${snap.customer.name} (${snap.finance.accountCode})`, margin, 15.2);
        }

        // Mandatory Per-Page Borrower Signature & Acknowledgment Strip above Footer (Pages 1..N)
        const sigStripY = pageHeight - 28;
        const sigBoxW = 54;
        const ackTextW = contentWidth - sigBoxW - 3;

        doc.setDrawColor(203, 213, 225);
        doc.setFillColor(248, 250, 252);
        doc.setLineWidth(0.28);
        doc.roundedRect(margin, sigStripY, contentWidth, 12.5, 1.2, 1.2, 'FD');

        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.6);
        doc.setTextColor(30, 58, 138);
        doc.text(`BORROWER PAGE ACKNOWLEDGMENT (PAGE ${i} OF ${totalPages})`, margin + 2.5, sigStripY + 4.3);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.4);
        doc.setTextColor(51, 65, 85);
        const ackTxt = `I, ${snap.customer.name}, confirm that I have read, understood & accepted all details/clauses on this page.`;
        doc.text(doc.splitTextToSize(ackTxt, ackTextW - 3), margin + 2.5, sigStripY + 8.3);

        const sigX = margin + contentWidth - sigBoxW;
        doc.setDrawColor(148, 163, 184);
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(sigX, sigStripY + 1, sigBoxW - 1.5, 10.5, 1, 1, 'FD');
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
export async function generateBothAgreementCopies(snap) {
    const logoDataUri = await getCompanyLogoDataUri();
    const officePdf = await generateAgreementPdfCopy(snap, 'OFFICE COPY', { logoDataUri });
    const customerPdf = await generateAgreementPdfCopy(snap, 'CUSTOMER COPY', { logoDataUri });
    return { officePdf, customerPdf };
}

/**
 * Generates an institutional-grade A4 Payment Receipt PDF (same visual standard as Agreements).
 */
export async function generateReceiptPdf(receipt) {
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
    const logoDataUri = await getCompanyLogoDataUri();

    const bizName = String(receipt.businessName || 'BizPerform Electronics & Finance').trim();
    const bizAddress = String(receipt.businessAddress || '').trim();
    const bizPhone = String(receipt.businessPhone || '').trim();
    const rcptNo = String(receipt.receiptNo || 'RCPT');
    const isForeclosure = Boolean(receipt.isForeclosure);

    // Top Navy Banner (matching Agreement PDF design)
    doc.setFillColor(15, 23, 42);
    doc.rect(0, 0, pageWidth, 31, 'F');
    doc.setFillColor(37, 99, 235);
    doc.rect(0, 31, pageWidth, 1.4, 'F');

    doc.setFillColor(255, 255, 255);
    doc.roundedRect(margin, 6, 16, 16, 2, 2, 'F');
    if (logoDataUri) {
        try {
            doc.addImage(logoDataUri, 'PNG', margin + 1.5, 7.5, 13, 13);
        } catch {
            doc.setTextColor(37, 99, 235);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8.5);
            doc.text('BP', margin + 8, 15, { align: 'center' });
        }
    } else {
        doc.setTextColor(37, 99, 235);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.text('BP', margin + 8, 15, { align: 'center' });
    }

    const titleX = margin + 20;
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    doc.text(bizName.toUpperCase(), titleX, 12.6, { maxWidth: contentWidth - 74 });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(203, 213, 225);
    const contactLine = [bizAddress, bizPhone ? `Ph: ${bizPhone}` : ''].filter(Boolean).join('  |  ');
    if (contactLine) {
        doc.text(contactLine, titleX, 18.8, { maxWidth: contentWidth - 74 });
    }

    const badgeFill = isForeclosure ? [217, 119, 6] : [5, 150, 105];
    doc.setFillColor(...badgeFill);
    doc.roundedRect(pageWidth - margin - 48, 5, 48, 7.8, 1.5, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.text(isForeclosure ? 'FORECLOSURE RECEIPT' : 'PAYMENT RECEIPT', pageWidth - margin - 24, 10.2, { align: 'center' });

    doc.setFontSize(8.5);
    doc.setTextColor(226, 232, 240);
    doc.text(`RCPT: ${rcptNo}`, pageWidth - margin, 17.6, { align: 'right' });
    doc.text(`DATE: ${receipt.paymentDate || '-'}`, pageWidth - margin, 22.4, { align: 'right' });
    doc.text(`A/C: ${receipt.accountCode || '-'}`, pageWidth - margin, 27.2, { align: 'right' });

    // Document Title
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(isForeclosure ? 'OFFICIAL FORECLOSURE & SETTLEMENT RECEIPT' : 'OFFICIAL EMI PAYMENT RECEIPT', pageWidth / 2, 39.5, { align: 'center' });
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
        receipt.onlineAccount ? `(${receipt.onlineAccount})` : '',
        receipt.bankOrUpiName ? `- ${receipt.bankOrUpiName}` : ''
    ].filter(Boolean).join(' ');

    // Section 1: Customer & Transaction Details
    const s1Y = drawBanner('1. RECEIPT, CUSTOMER & PAYMENT DETAILS', 45.5);
    doc.autoTable({
        startY: s1Y,
        margin: { left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 9.4, cellPadding: 2.5, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        columnStyles: {
            0: { fontStyle: 'bold', cellWidth: 36, fillColor: [248, 250, 252] },
            1: { cellWidth: contentWidth / 2 - 36 },
            2: { fontStyle: 'bold', cellWidth: 36, fillColor: [248, 250, 252] },
            3: { cellWidth: contentWidth / 2 - 36 }
        },
        body: [
            ['Receipt Number', rcptNo, 'Payment Date', String(receipt.paymentDate || '-')],
            ['Customer Name', `${receipt.customerName || '-'}${receipt.customerCode ? ` (${receipt.customerCode})` : ''}`, 'Mobile Number', String(receipt.customerMobile || '-')],
            ['Finance Account', String(receipt.accountCode || '-'), 'Financed Product', String(receipt.productName || '-')],
            ['Payment Mode', modeDisplay, 'Ref / UTR No.', String(receipt.referenceNo || 'N/A')],
            ['Transaction ID', String(receipt.paymentId || '-'), 'Issued By', String(receipt.issuedBy || 'Staff')]
        ]
    });

    let curY = doc.lastAutoTable.finalY + 5;

    // Section 2: Installment Allocation Breakdown
    const allocs = Array.isArray(receipt.allocations) ? receipt.allocations : [];
    const s2Y = drawBanner(`2. INSTALLMENT ALLOCATION BREAKDOWN (${allocs.length} ${allocs.length === 1 ? 'ENTRY' : 'ENTRIES'})`, curY);
    const allocRows = allocs.length > 0
        ? allocs.map(a => [
            `EMI #${a.installmentNo}`,
            formatPdfINR(a.allocatedPrincipal || 0),
            formatPdfINR(a.allocatedInterest || 0),
            formatPdfINR(a.allocatedAmount || 0)
        ])
        : [[isForeclosure ? 'Full Foreclosure Settlement' : 'Account Payment', formatPdfINR(receipt.allocatedPrincipal || receipt.amount || 0), formatPdfINR(receipt.allocatedInterest || 0), formatPdfINR(receipt.amount || 0)]];

    allocRows.push([
        { content: 'TOTAL RECEIVED', styles: { fontStyle: 'bold', fillColor: [241, 245, 249], halign: 'right' } },
        { content: formatPdfINR(receipt.allocatedPrincipal ?? allocs.reduce((s, a) => s + Number(a.allocatedPrincipal || 0), 0)), styles: { fontStyle: 'bold', fillColor: [241, 245, 249], halign: 'right' } },
        { content: formatPdfINR(receipt.allocatedInterest ?? allocs.reduce((s, a) => s + Number(a.allocatedInterest || 0), 0)), styles: { fontStyle: 'bold', fillColor: [241, 245, 249], halign: 'right' } },
        { content: formatPdfINR(receipt.amount || 0), styles: { fontStyle: 'bold', fillColor: [220, 252, 231], textColor: [5, 150, 105], halign: 'right' } }
    ]);

    doc.autoTable({
        startY: s2Y,
        margin: { left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 9.4, cellPadding: 2.5, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        headStyles: { fillColor: [30, 58, 138], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 9.4 },
        columnStyles: {
            0: { fontStyle: 'bold', cellWidth: 46 },
            1: { halign: 'right' },
            2: { halign: 'right' },
            3: { halign: 'right', fontStyle: 'bold' }
        },
        head: [['Installment / Particulars', 'Principal Paid', 'Interest Paid', 'Total Allocated']],
        body: allocRows
    });

    curY = doc.lastAutoTable.finalY + 5;

    // Section 3: Payment Highlight & Outstanding Summary
    const s3Y = drawBanner('3. PAYMENT SUMMARY & REMAINING LOAN BALANCE', curY);
    const outAfter = round2(receipt.outstandingAfter || 0);
    doc.autoTable({
        startY: s3Y,
        margin: { left: margin, right: margin },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 9.6, cellPadding: 3, textColor: [30, 41, 59], lineColor: [203, 213, 225], lineWidth: 0.2 },
        columnStyles: {
            0: { fontStyle: 'bold', cellWidth: 52, fillColor: [248, 250, 252] },
            1: { halign: 'right', fontStyle: 'bold' },
            2: { fontStyle: 'bold', cellWidth: 54, fillColor: [248, 250, 252] },
            3: { halign: 'right', fontStyle: 'bold' }
        },
        body: [[
            'TOTAL AMOUNT PAID',
            { content: formatPdfINR(receipt.amount || 0), styles: { fillColor: [220, 252, 231], textColor: [5, 150, 105], fontSize: 10.8 } },
            'BALANCE AFTER PAYMENT',
            { content: outAfter <= 0 ? `${formatPdfINR(0)} (CLOSED)` : formatPdfINR(outAfter), styles: { fillColor: [239, 246, 255], textColor: [37, 99, 235], fontSize: 10.4 } }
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
    doc.text('RECEIPT DECLARATION & NOTE', margin + 3, curY + 5.5);
    doc.setTextColor(71, 85, 105);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    const footerNote = String(receipt.receiptFooter || 'Thank you for your timely EMI payment.').trim();
    doc.text(`${footerNote}\nThis receipt is system-verified against Finance Account ${receipt.accountCode || '-'}.`, margin + 3, curY + 11.5, { maxWidth: leftW - 6 });

    const rx = margin + leftW + 4;
    doc.setTextColor(30, 58, 138);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('AUTHORIZED RECEIVER / CASHIER', rx + 3, curY + 5.5);
    doc.setTextColor(30, 41, 59);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.text(`Issued By: ${String(receipt.issuedBy || 'Staff')}`, rx + 3, curY + 11);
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
