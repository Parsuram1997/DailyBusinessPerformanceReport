// mab-banks.js — Bank catalog with real brand marks/colors, searchable options & masking utilities

export const BANK_CATALOG = [
    { id: 'sbi', name: 'State Bank of India (SBI)', short: 'SBI', domain: 'sbi.co.in', bg: '#1d4ed8', fg: '#ffffff', mark: 'keyhole' },
    { id: 'hdfc', name: 'HDFC Bank', short: 'HDFC', domain: 'hdfcbank.com', bg: '#004c8f', accent: '#ed232a', fg: '#ffffff', mark: 'hdfc' },
    { id: 'icici', name: 'ICICI Bank', short: 'ICICI', domain: 'icicibank.com', bg: '#b02a30', accent: '#f37021', fg: '#ffffff', mark: 'icici' },
    { id: 'axis', name: 'Axis Bank', short: 'AXIS', domain: 'axisbank.com', bg: '#97144d', fg: '#ffffff', mark: 'axis' },
    { id: 'kotak', name: 'Kotak Mahindra Bank', short: 'KOTAK', domain: 'kotak.com', bg: '#ed1c24', accent: '#003874', fg: '#ffffff', mark: 'kotak' },
    { id: 'pnb', name: 'Punjab National Bank (PNB)', short: 'PNB', domain: 'pnbindia.in', bg: '#a20e37', accent: '#fbbf24', fg: '#ffffff', mark: 'pnb' },
    { id: 'bob', name: 'Bank of Baroda (BoB)', short: 'BoB', domain: 'bankofbaroda.in', bg: '#f26522', fg: '#ffffff', mark: 'bob' },
    { id: 'canara', name: 'Canara Bank', short: 'CANARA', domain: 'canarabank.com', bg: '#0091da', accent: '#facc15', fg: '#ffffff', mark: 'canara' },
    { id: 'union', name: 'Union Bank of India', short: 'UBI', domain: 'unionbankofindia.co.in', bg: '#e31e24', accent: '#00529b', fg: '#ffffff', mark: 'union' },
    { id: 'boi', name: 'Bank of India (BOI)', short: 'BOI', domain: 'bankofindia.co.in', bg: '#ea580c', accent: '#1e3a8a', fg: '#ffffff', mark: 'star' },
    { id: 'indian', name: 'Indian Bank', short: 'IB', domain: 'indianbank.in', bg: '#1e40af', accent: '#f59e0b', fg: '#ffffff', mark: 'text' },
    { id: 'central', name: 'Central Bank of India', short: 'CBI', domain: 'centralbankofindia.co.in', bg: '#0369a1', accent: '#ef4444', fg: '#ffffff', mark: 'text' },
    { id: 'iob', name: 'Indian Overseas Bank (IOB)', short: 'IOB', domain: 'iob.in', bg: '#1d4ed8', fg: '#ffffff', mark: 'text' },
    { id: 'uco', name: 'UCO Bank (UCO)', short: 'UCO', domain: 'ucobank.com', bg: '#0891b2', accent: '#facc15', fg: '#ffffff', mark: 'text' },
    { id: 'bom', name: 'Bank of Maharashtra', short: 'BoM', domain: 'bankofmaharashtra.in', bg: '#0284c7', fg: '#ffffff', mark: 'text' },
    { id: 'psb', name: 'Punjab & Sind Bank', short: 'PSB', domain: 'punjabandsindbank.co.in', bg: '#15803d', accent: '#facc15', fg: '#ffffff', mark: 'text' },
    { id: 'indusind', name: 'IndusInd Bank', short: 'INDUS', domain: 'indusind.com', bg: '#9b1c26', fg: '#ffffff', mark: 'text' },
    { id: 'yes', name: 'Yes Bank', short: 'YES', domain: 'yesbank.in', bg: '#0060aa', accent: '#ed1c24', fg: '#ffffff', mark: 'yes' },
    { id: 'idfc', name: 'IDFC FIRST Bank', short: 'IDFC', domain: 'idfcfirstbank.com', bg: '#9d1d27', fg: '#ffffff', mark: 'text' },
    { id: 'federal', name: 'Federal Bank', short: 'FED', domain: 'federalbank.co.in', bg: '#004b8d', accent: '#f7b500', fg: '#ffffff', mark: 'text' },
    { id: 'bandhan', name: 'Bandhan Bank', short: 'BANDHAN', domain: 'bandhanbank.com', bg: '#003a70', accent: '#e31837', fg: '#ffffff', mark: 'text' },
    { id: 'rbl', name: 'RBL Bank', short: 'RBL', domain: 'rblbank.com', bg: '#1e3a8a', accent: '#dc2626', fg: '#ffffff', mark: 'text' },
    { id: 'sib', name: 'South Indian Bank', short: 'SIB', domain: 'southindianbank.com', bg: '#b91c1c', fg: '#ffffff', mark: 'text' },
    { id: 'karnataka', name: 'Karnataka Bank', short: 'KBL', domain: 'karnatakabank.com', bg: '#7c3aed', fg: '#ffffff', mark: 'text' },
    { id: 'kvb', name: 'Karur Vysya Bank (KVB)', short: 'KVB', domain: 'kvb.co.in', bg: '#16a34a', fg: '#ffffff', mark: 'text' },
    { id: 'cub', name: 'City Union Bank', short: 'CUB', domain: 'cityunionbank.com', bg: '#0f766e', fg: '#ffffff', mark: 'text' },
    { id: 'dcb', name: 'DCB Bank', short: 'DCB', domain: 'dcbbank.com', bg: '#0369a1', fg: '#ffffff', mark: 'text' },
    { id: 'idbi', name: 'IDBI Bank', short: 'IDBI', domain: 'idbibank.in', bg: '#007a53', accent: '#f59e0b', fg: '#ffffff', mark: 'text' },
    { id: 'au', name: 'AU Small Finance Bank', short: 'AU', domain: 'aubank.in', bg: '#5b21b6', accent: '#f97316', fg: '#ffffff', mark: 'text' },
    { id: 'equitas', name: 'Equitas Small Finance Bank', short: 'EQUITAS', domain: 'equitasbank.com', bg: '#1e40af', accent: '#10b981', fg: '#ffffff', mark: 'text' },
    { id: 'ujjivan', name: 'Ujjivan Small Finance Bank', short: 'UJJIVAN', domain: 'ujjivansfb.in', bg: '#0e7490', fg: '#ffffff', mark: 'text' },
    { id: 'jana', name: 'Jana Small Finance Bank', short: 'JANA', domain: 'janabank.com', bg: '#b45309', fg: '#ffffff', mark: 'text' },
    { id: 'slice', name: 'Slice Small Finance Bank (SLICE)', short: 'SLICE', domain: 'sliceit.com', bg: '#7c3aed', accent: '#c084fc', fg: '#ffffff', mark: 'slice' },
    { id: 'airtel', name: 'Airtel Payments Bank', short: 'AIRTEL', domain: 'airtel.in', bg: '#dc2626', fg: '#ffffff', mark: 'text' },
    { id: 'ippb', name: 'India Post Payments Bank (IPPB)', short: 'IPPB', domain: 'ippbonline.com', bg: '#991b1b', accent: '#facc15', fg: '#ffffff', mark: 'text' },
    { id: 'jio', name: 'Jio Payments Bank', short: 'JIO', domain: 'jiopaymentsbank.com', bg: '#1d4ed8', accent: '#60a5fa', fg: '#ffffff', mark: 'text' },
    { id: 'paytm', name: 'Paytm Payments Bank', short: 'PAYTM', domain: 'paytmbank.com', bg: '#0284c7', accent: '#1e293b', fg: '#ffffff', mark: 'text' },
    { id: 'crgb', name: 'Chhattisgarh Rajya Gramin Bank (CRGB)', short: 'CGB', domain: 'cgbank.in', bg: '#15803d', accent: '#f97316', fg: '#ffffff', mark: 'text', aliases: ['chhattisgarh grameen bank', 'crgb', 'cgb'] },
    { id: 'fino', name: 'Fino Payments Bank', short: 'FINO', domain: 'finobank.com', bg: '#1d4ed8', accent: '#f97316', fg: '#ffffff', mark: 'text', aliases: ['fino bank'] },
    { id: 'jsb', name: 'Jilla Sahakari Bank (JSB)', short: 'JSB', domain: '', bg: '#0f766e', accent: '#2dd4bf', fg: '#ffffff', mark: 'text', aliases: ['jilla sakahari bank', 'jilla sahakari'] },
    { id: 'hsbc', name: 'HSBC Bank', short: 'HSBC', domain: 'hsbc.co.in', bg: '#db0011', fg: '#ffffff', mark: 'text' },
    { id: 'scb', name: 'Standard Chartered Bank', short: 'SCB', domain: 'sc.com', bg: '#047857', accent: '#2563eb', fg: '#ffffff', mark: 'text' },
    { id: 'dbs', name: 'DBS Bank India', short: 'DBS', domain: 'dbs.com', bg: '#dc2626', fg: '#ffffff', mark: 'text' },
    { id: 'other', name: 'Other / Custom Bank', short: 'BANK', domain: '', bg: '#7f13ec', fg: '#ffffff', mark: 'icon' }
];

export function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function findBankMeta(bankIdOrName) {
    if (!bankIdOrName) return null;
    const raw = String(bankIdOrName).trim().toLowerCase();
    return BANK_CATALOG.find(b =>
        b.id === raw ||
        b.name.toLowerCase() === raw ||
        b.short.toLowerCase() === raw ||
        (Array.isArray(b.aliases) && b.aliases.some(a => a === raw || raw.includes(a))) ||
        (b.id !== 'other' && raw.includes(b.short.toLowerCase()) && b.short.length >= 3)
    ) || null;
}

export function buildBankSvgInner(bank) {
    if (!bank || bank.mark === 'icon') {
        return `<span class="material-symbols-outlined text-white" style="font-size: 62%;">account_balance</span>`;
    }
    const accent = bank.accent || '#ffffff';
    switch (bank.mark) {
        case 'keyhole': // SBI circular keyhole
            return `<svg viewBox="0 0 40 40" class="w-3/4 h-3/4"><circle cx="20" cy="20" r="16" fill="#fff"/><circle cx="20" cy="17.5" r="4.5" fill="${bank.bg}"/><rect x="18" y="20" width="4" height="16" fill="${bank.bg}"/></svg>`;
        case 'hdfc': // HDFC Red frame + Blue square
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#004c8f"/><rect x="7" y="7" width="26" height="26" fill="#ed232a"/><rect x="11" y="11" width="18" height="18" fill="#fff"/><rect x="14.5" y="14.5" width="11" height="11" fill="#004c8f"/><rect x="18.5" y="7" width="3" height="26" fill="#fff"/><rect x="7" y="18.5" width="26" height="3" fill="#fff"/></svg>`;
        case 'icici': // ICICI bold i-swoosh emblem
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#b02a30"/><circle cx="23" cy="11" r="3.2" fill="#f37021"/><path d="M16 17h9l-4 14h-9l4-14z" fill="#fff"/></svg>`;
        case 'axis': // Axis burgundy geometric A
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#97144d"/><polygon points="20,7 32,32 25,32 20,21 15,32 8,32" fill="#fff"/><polygon points="20,21 25,32 15,32" fill="#97144d"/></svg>`;
        case 'kotak': // Kotak red/blue infinity mark
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#ed1c24"/><path d="M9 20c0-4 3-7 6.5-7 3 0 4.5 2.5 4.5 2.5S21.5 13 24.5 13C28 13 31 16 31 20s-3 7-6.5 7c-3 0-4.5-2.5-4.5-2.5S18.5 27 15.5 27C12 27 9 24 9 20z" fill="none" stroke="#fff" stroke-width="3.2"/></svg>`;
        case 'bob': // BoB stylized B
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#f26522"/><path d="M12 10h10a5.5 5.5 0 0 1 0 11H12V10zm0 11h11a5.5 5.5 0 0 1 0 10H12V21z" fill="none" stroke="#fff" stroke-width="3.2"/></svg>`;
        case 'pnb': // PNB monogram
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#a20e37"/><rect x="5" y="5" width="30" height="30" rx="6" fill="none" stroke="#fbbf24" stroke-width="2"/><text x="20" y="24" text-anchor="middle" font-family="Inter,sans-serif" font-weight="900" font-size="11" fill="#fbbf24">PNB</text></svg>`;
        case 'canara': // Canara dual-triangle mark
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#0091da"/><polygon points="20,8 31,28 9,28" fill="#facc15"/><polygon points="20,15 26,28 14,28" fill="#0091da"/></svg>`;
        case 'union': // Union intertwined U
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#00529b"/><path d="M12 11v11a8 8 0 0 0 16 0V11" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/><circle cx="20" cy="14" r="3.5" fill="#e31e24"/></svg>`;
        case 'yes': // Yes Bank tick mark
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#0060aa"/><path d="M10 21l7 7 14-15" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="30" cy="13" r="3" fill="#ed1c24"/></svg>`;
        case 'slice': // Slice bold S brand emblem
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="#7c3aed"/><text x="20" y="23.5" text-anchor="middle" font-family="Inter,sans-serif" font-weight="900" font-size="9.5" fill="#ffffff" letter-spacing="0.4">slice</text><rect x="9" y="27.5" width="22" height="2.6" rx="1.3" fill="#c084fc"/></svg>`;
        default: {
            const label = escapeHtml(bank.short.slice(0, 5));
            const fontSize = label.length >= 5 ? '8.5' : (label.length >= 4 ? '9.5' : '12');
            return `<svg viewBox="0 0 40 40" class="w-full h-full"><rect width="40" height="40" rx="8" fill="${bank.bg}"/><rect x="3" y="3" width="34" height="34" rx="6" fill="none" stroke="${accent}" stroke-opacity="0.45" stroke-width="1.5"/><text x="20" y="24" text-anchor="middle" font-family="Inter,sans-serif" font-weight="900" font-size="${fontSize}" fill="#ffffff">${label}</text></svg>`;
        }
    }
}

/**
 * Renders the bank logo with Clearbit/domain real-logo attempt when domain exists
 * and instant seamless fallback to crisp official-color inline SVG brand emblem
 * (or professional bank icon if logo unavailable / custom bank).
 */
export function renderBankLogoHtml(bankIdOrName, sizeClass = 'size-11', roundedClass = 'rounded-2xl') {
    const meta = findBankMeta(bankIdOrName);
    const displayBank = meta || {
        id: 'custom',
        name: bankIdOrName || 'Bank',
        short: String(bankIdOrName || 'BANK').replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase() || 'BANK',
        domain: '',
        bg: '#7f13ec',
        mark: 'icon'
    };

    const svgFallback = buildBankSvgInner(displayBank);
    const domainUrl = displayBank.domain ? `https://logo.clearbit.com/${displayBank.domain}` : '';

    return `
        <div class="${sizeClass} ${roundedClass} relative overflow-hidden flex items-center justify-center shrink-0 shadow-md border border-white/15" style="background:${displayBank.bg};" title="${escapeHtml(displayBank.name)}">
            <div class="w-full h-full flex items-center justify-center mab-logo-svg">${svgFallback}</div>
            ${domainUrl ? `<img src="${domainUrl}" alt="${escapeHtml(displayBank.name)}" class="hidden absolute inset-0 w-full h-full object-contain bg-white p-1" onload="this.classList.remove('hidden'); this.previousElementSibling?.classList.add('hidden');" onerror="this.remove();" loading="lazy" />` : ''}
        </div>
    `;
}

function hexToRgbTuple(hex, fallback = '127, 19, 236') {
    const clean = String(hex || '').replace('#', '').trim();
    if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
    const n = parseInt(clean, 16);
    return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

export function getBankTheme(bankIdOrName) {
    const meta = findBankMeta(bankIdOrName);
    const color = meta?.bg || '#7f13ec';
    const accent = meta?.accent || color;
    return {
        color,
        accent,
        rgb: hexToRgbTuple(color),
        accentRgb: hexToRgbTuple(accent)
    };
}

export function maskAccountNumber(raw) {
    const clean = String(raw || '').replace(/[\s-]+/g, '');
    if (!clean) return '••••';
    const last4 = clean.slice(-4);
    return `•••• ${last4}`;
}

export function obfuscateAccountNumber(raw) {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    try {
        return 'OBF1:' + btoa(unescape(encodeURIComponent(clean)));
    } catch {
        return '';
    }
}

export function deobfuscateAccountNumber(token, maskedFallback = '') {
    if (!token || typeof token !== 'string') return maskedFallback;
    if (!token.startsWith('OBF1:')) return token;
    try {
        return decodeURIComponent(escape(atob(token.slice(5))));
    } catch {
        return maskedFallback;
    }
}
