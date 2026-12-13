// auth.js
// ─── Global Sidebar Mode (Hover, Expand, Contract) ───────────────────
(function() {
    try {
        const mode = localStorage.getItem('biz_sidebar_mode') || 'hover';
        document.documentElement.setAttribute('data-sidebar-mode', mode);
    } catch(e) {}

    const style = document.createElement('style');
    style.id = 'sidebar-mode-styles';
    style.textContent = `
        /* ─── Compact Sidebar & Slim Scrollbar Styles ─── */
        .sidebar-nav-scroll {
            scrollbar-width: thin;
            scrollbar-color: rgba(127, 19, 236, 0.25) transparent;
        }
        .sidebar-nav-scroll::-webkit-scrollbar {
            width: 4px;
        }
        .sidebar-nav-scroll::-webkit-scrollbar-track {
            background: transparent;
        }
        .sidebar-nav-scroll::-webkit-scrollbar-thumb {
            background-color: rgba(127, 19, 236, 0.25);
            border-radius: 9999px;
        }
        .sidebar-nav-scroll::-webkit-scrollbar-thumb:hover {
            background-color: rgba(127, 19, 236, 0.5);
        }

        @media (min-width: 1024px) {
            /* Compact heights and paddings for all sidebar elements */
            #sidebar .sidebar-logo-container {
                padding-top: 0.625rem !important;
                padding-bottom: 0.375rem !important;
            }
            #sidebar .nav-link {
                padding-top: 0.375rem !important;
                padding-bottom: 0.375rem !important;
                min-height: 2.125rem !important;
            }

            /* In hover mode, hide the scrollbar thumb when not hovered so collapsed 5.5rem looks pristine */
            html:not([data-sidebar-mode="expand"]) #sidebar:not(:hover) .sidebar-nav-scroll {
                scrollbar-width: none;
                -ms-overflow-style: none;
            }
            html:not([data-sidebar-mode="expand"]) #sidebar:not(:hover) .sidebar-nav-scroll::-webkit-scrollbar {
                display: none;
                width: 0;
            }

            /* ─── Expand Mode: Always Expanded (Compact 13.5rem width, labels visible) ─── */
            html[data-sidebar-mode="expand"] #sidebar {
                width: 13.5rem !important;
                box-shadow: 4px 0 15px rgba(0,0,0,0.03) !important;
            }
            html[data-sidebar-mode="expand"] #sidebar .sidebar-logo-container {
                justify-content: flex-start !important;
                padding-left: 1.25rem !important;
                padding-right: 1.25rem !important;
            }
            html[data-sidebar-mode="expand"] #sidebar .nav-link {
                justify-content: flex-start !important;
                padding-left: 0.75rem !important;
                padding-right: 0.75rem !important;
                margin-left: 0 !important;
                margin-right: 0 !important;
            }
            html[data-sidebar-mode="expand"] #sidebar .sidebar-text,
            html[data-sidebar-mode="expand"] #sidebar .nav-text {
                opacity: 1 !important;
                transform: translateX(0) !important;
                width: auto !important;
                margin-left: 0.625rem !important;
                display: inline-block !important;
                overflow: visible !important;
            }
            html[data-sidebar-mode="expand"] #sidebar .profile-card {
                padding-left: 0.5rem !important;
                padding-right: 0.5rem !important;
            }
            html[data-sidebar-mode="expand"] #sidebar .profile-card > div {
                justify-content: flex-start !important;
            }

            /* ─── Contract Mode: Always Collapsed (Mini 5.5rem width, no expand on hover) ─── */
            html[data-sidebar-mode="contract"] #sidebar,
            html[data-sidebar-mode="contract"] #sidebar:hover {
                width: 5.5rem !important;
                box-shadow: none !important;
            }
            html[data-sidebar-mode="contract"] #sidebar .sidebar-nav-scroll {
                scrollbar-width: none;
                -ms-overflow-style: none;
            }
            html[data-sidebar-mode="contract"] #sidebar .sidebar-nav-scroll::-webkit-scrollbar {
                display: none;
                width: 0;
            }
            html[data-sidebar-mode="contract"] #sidebar:hover .sidebar-logo-container {
                justify-content: center !important;
                padding-left: 0 !important;
                padding-right: 0 !important;
            }
            html[data-sidebar-mode="contract"] #sidebar:hover .nav-link {
                justify-content: center !important;
                padding-left: 0 !important;
                padding-right: 0 !important;
                margin-left: auto !important;
                margin-right: auto !important;
            }
            html[data-sidebar-mode="contract"] #sidebar .sidebar-text,
            html[data-sidebar-mode="contract"] #sidebar .nav-text,
            html[data-sidebar-mode="contract"] #sidebar:hover .sidebar-text,
            html[data-sidebar-mode="contract"] #sidebar:hover .nav-text {
                opacity: 0 !important;
                transform: translateX(-10px) !important;
                width: 0 !important;
                margin-left: 0 !important;
                display: none !important;
                overflow: hidden !important;
            }
            html[data-sidebar-mode="contract"] #sidebar:hover .profile-card {
                background: transparent !important;
                border-color: transparent !important;
                padding-left: 0 !important;
                padding-right: 0 !important;
            }
            html[data-sidebar-mode="contract"] #sidebar:hover .profile-card > div {
                justify-content: center !important;
            }
        }
    `;
    if (document.head) {
        document.head.appendChild(style);
    } else {
        document.addEventListener('DOMContentLoaded', () => {
            if (!document.getElementById('sidebar-mode-styles')) {
                document.head.appendChild(style);
            }
        });
    }
})();

window.applySidebarMode = function(mode) {
    const validMode = ['hover', 'expand', 'contract'].includes(mode) ? mode : 'hover';
    document.documentElement.setAttribute('data-sidebar-mode', validMode);
    try {
        localStorage.setItem('biz_sidebar_mode', validMode);
    } catch(e) {}
    window.dispatchEvent(new CustomEvent('sidebarModeChanged', { detail: { mode: validMode } }));
};
// ─── SESSION STORAGE: Use localStorage for PWA compatibility ──────────────────
// PWA standalone mode creates a fresh context every time → sessionStorage resets.
// We use localStorage so login survives app restarts and navigation between pages.
// ─────────────────────────────────────────────────────────────────────────────

// ─── Users & Roles ───────────────────────────────────────────
const ADMIN_EMAILS = [
    'parsuramnaik5@gmail.com'
];

window.isUserAdmin = function(email) {
    if (!email) return false;
    const e = email.toLowerCase().trim();
    const customAdmin = (localStorage.getItem('biz_admin_email') || '').toLowerCase().trim();
    if (customAdmin && e === customAdmin) return true;
    return ADMIN_EMAILS.some(a => a.toLowerCase().trim() === e);
};

window.handleGoogleLoginSuccess = function(user) {
    const email = user.email || '';
    const name = user.displayName || (email ? email.split('@')[0] : 'User');
    const photo = user.photoURL || '';
    const isAdmin = window.isUserAdmin(email);
    const role = isAdmin ? 'admin' : 'user';

    window.authSet('isLoggedIn', 'true');
    window.authSet('userRole', role);
    window.authSet('username', name);
    window.authSet('userEmail', email);
    window.authSet('loginTimeMs', String(Date.now()));
    window.authSet('sessionId', 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
    if (photo) {
        window.authSet('userPhoto', photo);
    }

    if (!localStorage.getItem('auth_deviceId')) {
        const stableId = 'dev_' + (
            typeof crypto !== 'undefined' && crypto.randomUUID
                ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
                : Math.random().toString(36).slice(2, 14)
        );
        localStorage.setItem('auth_deviceId', stableId);
    }

    setTimeout(() => {
        window.location.href = 'daily-txn.html';
    }, 400);
};

const USERS = [
    { username: 'DNONLINECENTER', password: 'Tongpal@123', role: 'user' },
    { username: 'Mybusiness',     password: 'Mamta@123',   role: 'admin' }
];

// ─── Auth Helpers (localStorage-backed) ──────────────────────────────────────
window.authGet = function(key) {
    // Try localStorage first (PWA-persistent), fallback to sessionStorage (legacy)
    return localStorage.getItem('auth_' + key) || sessionStorage.getItem(key);
};
window.authSet = function(key, value) {
    localStorage.setItem('auth_' + key, value);
    sessionStorage.setItem(key, value); // keep both in sync
};
window.authRemove = function(key) {
    localStorage.removeItem('auth_' + key);
    sessionStorage.removeItem(key);
};

(function() {
    const isLoggedIn = window.authGet('isLoggedIn') === 'true';
    const role       = window.authGet('userRole') || 'user';

    const path = window.location.pathname;
    const isIndexPage    = path.endsWith('/') || path.endsWith('index.html');
    const isPublicTool   = path.endsWith('img-to-pdf.html') ||
                           path.endsWith('passport-tool.html') ||
                           path.endsWith('image-compressor.html') ||
                           path.endsWith('pdf-compressor.html');
    const isSettingsPage = path.endsWith('settings-code.html');

    // Not logged in → redirect to login (except public tools)
    if (!isLoggedIn && !isIndexPage && !isPublicTool) {
        window.location.replace('index.html');
        return;
    }

    // Already logged in → skip login page
    if (isLoggedIn && isIndexPage) {
        window.location.replace('daily-txn.html');
        return;
    }

    // Track last visited authenticated portal page so utility tools return to the exact caller page
    if (isLoggedIn && !isIndexPage && !isPublicTool) {
        const portalFile = (path.split('/').pop() || '').split('?')[0];
        if (portalFile && /^[a-zA-Z0-9_-]+\.html$/.test(portalFile) && portalFile !== 'index.html') {
            try { localStorage.setItem('biz_last_portal_page', portalFile); } catch (e) {}
        }
    }

    // Settings page → only admin allowed
    if (isLoggedIn && isSettingsPage && role !== 'admin') {
        window.location.replace('daily-txn.html');
        return;
    }

    // Hide settings nav links for non-admin users after DOM loads
    if (isLoggedIn && role !== 'admin') {
        document.addEventListener('DOMContentLoaded', () => {
            document.querySelectorAll('a[href="settings-code.html"]').forEach(el => {
                el.style.display = 'none';
            });
        });
    }

    // Store nav context for DOMContentLoaded unified mobile PWA navigation
    window.__bizAuthNavCtx = { isLoggedIn, role, isIndexPage, isPublicTool };
})();

function handleLogin(event) {
    if (event) event.preventDefault();
    const u = document.getElementById('username').value.trim();
    const p = document.getElementById('password').value;

    // Clear previous error
    const err = document.getElementById('login-error');
    if (err) err.classList.add('hidden');

    const btn = document.querySelector('#login-form button[type="submit"]');
    const originalBtnContent = btn ? btn.innerHTML : '';

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<svg class="animate-spin -ml-1 mr-2 h-5 w-5 text-white inline-block" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg> <span>Signing In...</span>`;
    }

    const matched = USERS.find(user => user.username === u && user.password === p);

    if (matched) {
        // Use authSet so both localStorage and sessionStorage are set
        window.authSet('isLoggedIn', 'true');
        window.authSet('userRole', matched.role);
        window.authSet('username', matched.username);
        window.authSet('loginTimeMs', String(Date.now()));
        window.authSet('sessionId', 'sess_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));

        // Generate a stable device ID tied to this device (not per-tab)
        // This persists across page loads and PWA restarts
        if (!localStorage.getItem('auth_deviceId')) {
            const stableId = 'dev_' + (
                typeof crypto !== 'undefined' && crypto.randomUUID
                    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
                    : Math.random().toString(36).slice(2, 14)
            );
            localStorage.setItem('auth_deviceId', stableId);
        }

        setTimeout(() => {
            window.location.href = 'daily-txn.html';
        }, 800);
    } else {
        setTimeout(() => {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalBtnContent;
            }
            if (err) {
                err.classList.remove('hidden');
            } else {
                alert('Invalid credentials. Please try again.');
            }
        }, 600);
    }
}

function handleLogout(event) {
    if (event) event.preventDefault();

    if (document.getElementById('logout-confirm-modal')) return;

    const modalHTML = `
    <div id="logout-confirm-modal" style="position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:999999;backdrop-filter:blur(4px);">
        <div style="background:white;padding:24px;border-radius:16px;box-shadow:0 10px 25px rgba(0,0,0,0.2);text-align:center;width:90%;max-width:320px;" class="dark:bg-slate-800">
            <div style="width:48px;height:48px;border-radius:50%;background:#ffe4e6;color:#e11d48;display:flex;align-items:center;justify-content:center;margin:0 auto 16px;" class="dark:bg-rose-500/20 dark:text-rose-400">
                <span class="material-symbols-outlined" style="font-size:24px;">logout</span>
            </div>
            <h3 style="margin-top:0;font-weight:bold;color:#1e293b;font-size:18px;margin-bottom:8px;" class="dark:text-white">Sign Out</h3>
            <p style="color:#64748b;font-size:13px;margin-bottom:24px;" class="dark:text-slate-400">Are you sure you want to log out of your account?</p>

            <div style="display:flex;gap:12px;">
                <button id="logout-cancel" style="flex:1;padding:10px;border:none;background:#f1f5f9;color:#475569;border-radius:8px;font-weight:bold;cursor:pointer;" class="dark:bg-slate-700 dark:text-white">Cancel</button>
                <button id="logout-confirm" style="flex:1;padding:10px;border:none;background:#e11d48;color:white;border-radius:8px;font-weight:bold;cursor:pointer;line-height:1.2;" class="hover:bg-rose-600 transition-colors">Logout</button>
            </div>
        </div>
    </div>`;

    document.body.insertAdjacentHTML('beforeend', modalHTML);

    const closeModal = () => {
        const m = document.getElementById('logout-confirm-modal');
        if (m) m.remove();
    };

    document.getElementById('logout-cancel').addEventListener('click', closeModal);
    document.getElementById('logout-confirm').addEventListener('click', () => {
        // Record explicit logout timestamp before clearing auth state
        try {
            if (typeof window._markSessionLoggedOut === 'function') {
                window._markSessionLoggedOut('logout');
            }
        } catch (_) {}

        // Show smooth logout animation
        const modal = document.getElementById('logout-confirm-modal');
        if (modal) modal.remove();

        const overlay = document.createElement('div');
        overlay.id = 'logout-overlay';
        overlay.style.cssText = `
            position: fixed; inset: 0; z-index: 9999999;
            background: linear-gradient(135deg, #7f13ec, #4f0890);
            display: flex; flex-direction: column;
            align-items: center; justify-content: center;
            animation: fadeInOverlay 0.3s ease forwards;
        `;
        overlay.innerHTML = `
            <style>
                @keyframes fadeInOverlay { from { opacity:0; } to { opacity:1; } }
                @keyframes spin { to { transform: rotate(360deg); } }
                @keyframes pulseText { 0%,100% { opacity:0.6; } 50% { opacity:1; } }
            </style>
            <div style="width:64px;height:64px;border:4px solid rgba(255,255,255,0.2);border-top-color:#fff;border-radius:50%;animation:spin 0.8s linear infinite;margin-bottom:24px;"></div>
            <h2 style="color:#fff;font-size:20px;font-weight:800;letter-spacing:0.5px;margin:0 0 8px;font-family:Inter,sans-serif;">Signing Out...</h2>
            <p style="color:rgba(255,255,255,0.65);font-size:13px;font-family:Inter,sans-serif;animation:pulseText 1.5s ease infinite;margin:0;">Please wait a moment</p>
        `;
        document.body.appendChild(overlay);

        setTimeout(() => {
            // Clear auth from BOTH storages
            window.authRemove('isLoggedIn');
            window.authRemove('userRole');
            window.authRemove('username');
            window.authRemove('userEmail');
            window.authRemove('userPhoto');
            window.authRemove('loginTimeMs');
            window.authRemove('sessionId');
            // Remove stable device ID so session tracker cleans up too
            localStorage.removeItem('auth_deviceId');
            try {
                if (window.firebaseSignOut) window.firebaseSignOut();
            } catch(e) {}
            window.location.replace('index.html');
        }, 1200);
    });
}

function initUnifiedMobileNav() {
    const ctx = window.__bizAuthNavCtx;
    if (!ctx || !ctx.isLoggedIn || ctx.isIndexPage || ctx.isPublicTool) return;

    const currentFile = (window.location.pathname.split('/').pop() || 'daily-txn.html').split('?')[0];
    const isAdmin = ctx.role === 'admin';

    const NAV_ITEMS = [
        { href: 'dashboard-code.html', icon: 'dashboard', label: 'Dashboard' },
        { href: 'add-entry-code.html', icon: 'add_circle', label: 'Add Entry' },
        { href: 'daily-txn.html', icon: 'point_of_sale', label: 'Daily Txn' },
        { href: 'transactions-code.html', icon: 'receipt_long', label: 'Txn Table' },
        { href: 'reports-code.html', icon: 'bar_chart', label: 'Analytics' },
        { href: 'credit-ledger-code.html', icon: 'menu_book', label: 'Credit Book' },
        { href: 'account-register-code.html', icon: 'how_to_reg', label: 'Acc Register' },
        { href: 'customer-deposit-code.html', icon: 'savings', label: 'Cust Deposit' },
        { href: 'pending-code.html', icon: 'pending_actions', label: 'Pending Txns' },
        { href: 'manage-emi.html', icon: 'credit_score', label: 'Manage EMI' },
        { href: 'bank-withdrawals-code.html', icon: 'account_balance', label: 'Bank Cashout' },
        { href: 'manage-mab.html', icon: 'assured_workload', label: 'Manage MAB' },
        { href: 'quick-note-code.html', icon: 'sticky_note_2', label: 'Quick Note', match: ['quick-note-code.html', 'quick-note.html'] },
        ...(isAdmin ? [{ href: 'settings-code.html', icon: 'settings', label: 'App Settings' }] : [])
    ];

    const isItemActive = (item) => {
        if (item.match) return item.match.includes(currentFile);
        return currentFile === item.href;
    };

    if (!document.getElementById('biz-mobile-nav-styles')) {
        const styleEl = document.createElement('style');
        styleEl.id = 'biz-mobile-nav-styles';
        styleEl.textContent = `
            .no-scrollbar::-webkit-scrollbar { display: none; }
            .no-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
            @media (max-width: 1023px) {
                main { padding-bottom: 6.25rem !important; }
                #bottom-nav {
                    display: flex !important;
                    align-items: center !important;
                    justify-content: flex-start !important;
                    gap: 0.5rem !important;
                    padding: 0.5rem 0.75rem !important;
                    position: fixed !important;
                    bottom: 0.5rem !important;
                    left: 0 !important;
                    right: 0 !important;
                    z-index: 50 !important;
                    overflow-x: auto !important;
                    scroll-behavior: smooth !important;
                    background: transparent !important;
                }
                #bottom-nav .mob-nav-tile {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    gap: 0.2rem;
                    width: 68px;
                    height: 68px;
                    border-radius: 1rem;
                    flex-shrink: 0;
                    text-decoration: none;
                    cursor: pointer;
                    font-family: Inter, sans-serif;
                    transition: transform 0.15s ease, box-shadow 0.15s ease;
                    backdrop-filter: blur(12px);
                    -webkit-backdrop-filter: blur(12px);
                }
                #bottom-nav .mob-nav-tile:active { transform: scale(0.95); }
                #bottom-nav .mob-nav-tile.is-inactive {
                    background: rgba(255, 255, 255, 0.92);
                    border: 1px solid rgba(127, 19, 236, 0.16);
                    color: #64748b;
                    box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
                }
                html.dark #bottom-nav .mob-nav-tile.is-inactive {
                    background: rgba(15, 23, 42, 0.92);
                    border-color: rgba(148, 163, 184, 0.18);
                    color: #94a3b8;
                    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
                }
                #bottom-nav .mob-nav-tile.is-active {
                    background: #7f13ec;
                    border: 1px solid rgba(255, 255, 255, 0.2);
                    color: #ffffff;
                    box-shadow: 0 8px 20px rgba(127, 19, 236, 0.38);
                }
                #bottom-nav .mob-nav-tile.is-menu-btn {
                    background: rgba(127, 19, 236, 0.12);
                    border: 1px solid rgba(127, 19, 236, 0.32);
                    color: #7f13ec;
                    box-shadow: 0 4px 12px rgba(127, 19, 236, 0.14);
                    position: sticky;
                    left: 0;
                    z-index: 2;
                }
                html.dark #bottom-nav .mob-nav-tile.is-menu-btn {
                    background: rgba(30, 16, 52, 0.96);
                    border-color: rgba(168, 85, 247, 0.45);
                    color: #c084fc;
                }
                #bottom-nav .mob-nav-tile.is-logout {
                    background: rgba(255, 241, 242, 0.94);
                    border: 1px solid rgba(244, 63, 94, 0.25);
                    color: #e11d48;
                    box-shadow: 0 4px 12px rgba(244, 63, 94, 0.1);
                }
                html.dark #bottom-nav .mob-nav-tile.is-logout {
                    background: rgba(45, 16, 28, 0.92);
                    border-color: rgba(244, 63, 94, 0.35);
                    color: #fb7185;
                }
                #bottom-nav .mob-nav-label {
                    font-size: 9.5px;
                    font-weight: 700;
                    line-height: 1.1;
                    text-align: center;
                    white-space: nowrap;
                    max-width: 62px;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                /* Global Mobile PWA Responsive Guardrails */
                html, body {
                    max-width: 100vw !important;
                    overflow-x: hidden !important;
                }
                main {
                    max-width: 100vw !important;
                    overflow-x: hidden !important;
                    padding-bottom: 6.25rem !important;
                }
                main select,
                main input:not([type="checkbox"]):not([type="radio"]),
                main textarea {
                    max-width: 100% !important;
                    min-width: 0 !important;
                    box-sizing: border-box;
                }
                .overflow-x-auto {
                    max-width: 100%;
                    -webkit-overflow-scrolling: touch;
                }
                div.swal2-popup {
                    width: calc(100vw - 1.5rem) !important;
                    max-width: 520px !important;
                    padding: 1rem !important;
                    border-radius: 1.25rem !important;
                }
                div.swal2-html-container {
                    margin-left: 0 !important;
                    margin-right: 0 !important;
                    max-height: 72vh !important;
                    overflow-y: auto !important;
                    overflow-x: auto !important;
                }
            }
            @media (min-width: 1024px) {
                #mobile-all-menu-sheet { display: none !important; }
            }
        `;
        document.head.appendChild(styleEl);
    }

    let bottomNav = document.getElementById('bottom-nav');
    if (!bottomNav) {
        bottomNav = document.createElement('nav');
        bottomNav.id = 'bottom-nav';
        bottomNav.className = 'lg:hidden fixed bottom-2 left-0 right-0 z-50 flex items-center gap-2 px-3 py-2 overflow-x-auto no-scrollbar scroll-smooth bg-transparent';
        document.body.appendChild(bottomNav);
    }

    const menuTriggerBtn = `
        <button type="button" id="mobile-all-menu-btn" aria-label="Open All Navigation" class="mob-nav-tile is-menu-btn">
            <span class="material-symbols-outlined text-xl">apps</span>
            <span class="mob-nav-label">All Menu</span>
        </button>
    `;

    const navTilesHtml = NAV_ITEMS.map(item => {
        const active = isItemActive(item);
        const stateCls = active
            ? 'is-active bg-primary text-white shadow-lg shadow-primary/30'
            : 'is-inactive text-slate-500 dark:text-slate-400';
        const iconCls = active ? 'material-symbols-outlined text-xl fill-1' : 'material-symbols-outlined text-xl';
        return `
            <a href="${item.href}" data-page="${item.href}" class="mob-nav-tile ${stateCls}">
                <span class="${iconCls}">${item.icon}</span>
                <span class="mob-nav-label">${item.label}</span>
            </a>
        `;
    }).join('');

    const logoutTileHtml = `
        <a href="#" class="logout-trigger mob-nav-tile is-logout">
            <span class="material-symbols-outlined text-xl">logout</span>
            <span class="mob-nav-label">Exit Portal</span>
        </a>
        <a id="back-to-login-bottom" href="index.html" class="hidden mob-nav-tile is-inactive">
            <span class="material-symbols-outlined text-xl">arrow_back</span>
            <span class="mob-nav-label">Back to Login</span>
        </a>
    `;

    bottomNav.className = 'lg:hidden fixed bottom-2 left-0 right-0 z-50 flex items-center gap-2 px-3 py-2 overflow-x-auto no-scrollbar scroll-smooth bg-transparent';
    bottomNav.innerHTML = menuTriggerBtn + navTilesHtml + logoutTileHtml;

    // Build full All-Menu 3-column sheet so every button is visible at once on Mobile PWA
    let sheet = document.getElementById('mobile-all-menu-sheet');
    if (!sheet) {
        sheet = document.createElement('div');
        sheet.id = 'mobile-all-menu-sheet';
        sheet.style.cssText = 'display:none;position:fixed;inset:0;z-index:99990;background:rgba(2,6,23,0.68);backdrop-filter:blur(6px);align-items:flex-end;justify-content:center;';
        document.body.appendChild(sheet);
    }

    const closeSheet = () => {
        sheet.style.display = 'none';
    };

    const renderSheetContent = () => {
        const dark = document.documentElement.classList.contains('dark');
        const panelBg = dark ? '#0f172a' : '#ffffff';
        const borderCol = dark ? 'rgba(148,163,184,0.2)' : 'rgba(148,163,184,0.25)';
        const textMain = dark ? '#f8fafc' : '#0f172a';
        const subText = dark ? '#94a3b8' : '#64748b';
        const sheetCardsHtml = NAV_ITEMS.map(item => {
            const active = isItemActive(item);
            return `
                <a href="${item.href}" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:12px 6px;border-radius:14px;text-decoration:none;border:1px solid ${active ? 'rgba(127,19,236,0.55)' : 'rgba(148,163,184,0.18)'};background:${active ? '#7f13ec' : (dark ? 'rgba(30,41,59,0.85)' : '#f8fafc')};color:${active ? '#ffffff' : (dark ? '#e2e8f0' : '#334155')};box-shadow:${active ? '0 8px 18px rgba(127,19,236,0.35)' : 'none'};">
                    <span class="material-symbols-outlined" style="font-size:22px;">${item.icon}</span>
                    <span style="font-size:11px;font-weight:700;text-align:center;line-height:1.15;">${item.label}</span>
                </a>
            `;
        }).join('');

        sheet.innerHTML = `
            <div style="width:100%;max-width:520px;max-height:85vh;overflow-y:auto;background:${panelBg};border-top:1px solid ${borderCol};border-radius:24px 24px 0 0;padding:18px 16px 24px;box-shadow:0 -12px 40px rgba(0,0,0,0.35);">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
                    <div style="display:flex;align-items:center;gap:10px;">
                        <img src="favicon.png" alt="BizPerform" style="width:32px;height:32px;border-radius:10px;object-fit:cover;">
                        <div>
                            <div style="font-size:14px;font-weight:800;color:${textMain};line-height:1.1;">BizPerform Menu</div>
                            <div style="font-size:10px;font-weight:700;color:#7f13ec;text-transform:uppercase;letter-spacing:0.06em;">All Portal Modules (${NAV_ITEMS.length + 1})</div>
                        </div>
                    </div>
                    <button type="button" id="mobile-sheet-close" style="width:34px;height:34px;border-radius:10px;border:1px solid ${borderCol};background:transparent;color:${subText};display:flex;align-items:center;justify-content:center;cursor:pointer;">
                        <span class="material-symbols-outlined" style="font-size:20px;">close</span>
                    </button>
                </div>
                <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;">
                    ${sheetCardsHtml}
                    <button type="button" class="logout-trigger" style="display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:12px 6px;border-radius:14px;border:1px solid rgba(244,63,94,0.35);background:${dark ? 'rgba(244,63,94,0.14)' : '#fff1f2'};color:${dark ? '#fb7185' : '#e11d48'};cursor:pointer;">
                        <span class="material-symbols-outlined" style="font-size:22px;">logout</span>
                        <span style="font-size:11px;font-weight:800;text-align:center;line-height:1.15;">Exit Portal</span>
                    </button>
                </div>
                <div style="margin-top:14px;padding-top:12px;border-top:1px solid ${borderCol};display:flex;align-items:center;justify-content:space-between;gap:10px;">
                    <span style="font-size:11px;font-weight:600;color:${subText};">Role: <strong style="color:${textMain};text-transform:uppercase;">${isAdmin ? 'Admin' : 'Staff'}</strong></span>
                    <button type="button" id="mobile-sheet-theme-btn" style="display:inline-flex;align-items:center;gap:6px;padding:8px 12px;border-radius:10px;border:1px solid ${borderCol};background:transparent;color:${textMain};font-size:11px;font-weight:700;cursor:pointer;">
                        <span class="material-symbols-outlined" style="font-size:16px;">${dark ? 'light_mode' : 'dark_mode'}</span>
                        <span>${dark ? 'Light Mode' : 'Dark Mode'}</span>
                    </button>
                </div>
            </div>
        `;

        sheet.querySelector('#mobile-sheet-close')?.addEventListener('click', closeSheet);
        sheet.querySelector('#mobile-sheet-theme-btn')?.addEventListener('click', () => {
            const nextDark = document.documentElement.classList.toggle('dark');
            localStorage.setItem('biz_theme', nextDark ? 'dark' : 'light');
            const sideIcon = document.getElementById('theme-icon');
            if (sideIcon) sideIcon.textContent = nextDark ? 'light_mode' : 'dark_mode';
            const sideLbl = document.getElementById('theme-label');
            if (sideLbl) sideLbl.textContent = nextDark ? 'Light Mode' : 'Dark Mode';
            renderSheetContent();
        });
        sheet.querySelectorAll('.logout-trigger').forEach(btn => {
            btn.addEventListener('click', (e) => {
                closeSheet();
                handleLogout(e);
            });
        });
    };

    sheet.addEventListener('click', (e) => {
        if (e.target === sheet) closeSheet();
    });

    document.getElementById('mobile-all-menu-btn')?.addEventListener('click', () => {
        renderSheetContent();
        sheet.style.display = 'flex';
    });

    // Auto-center active bottom-nav item after paint
    const activeTile = bottomNav.querySelector('.is-active');
    if (activeTile) {
        setTimeout(() => {
            const left = activeTile.offsetLeft - (bottomNav.clientWidth / 2) + (activeTile.clientWidth / 2);
            bottomNav.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
        }, 120);
    }
}

// Resolve safe return destination for utility tools (daily-txn.html, dashboard-code.html, etc.)
window.bizResolveBackTarget = function() {
    const safeHtmlRe = /^[a-zA-Z0-9_-]+\.html$/;
    const currentFile = (window.location.pathname.split('/').pop() || '').split('?')[0];
    try {
        const fromParam = new URLSearchParams(window.location.search).get('from');
        if (fromParam && safeHtmlRe.test(fromParam) && fromParam !== 'index.html') {
            return fromParam;
        }
        if (document.referrer) {
            const refUrl = new URL(document.referrer);
            if (refUrl.origin === window.location.origin) {
                const refFile = (refUrl.pathname.split('/').pop() || '').split('?')[0];
                if (refFile && safeHtmlRe.test(refFile) && refFile !== 'index.html' && refFile !== currentFile) {
                    return refFile;
                }
            }
        }
        if (window.authGet('isLoggedIn') === 'true') {
            const lastPage = localStorage.getItem('biz_last_portal_page');
            if (lastPage && safeHtmlRe.test(lastPage) && lastPage !== 'index.html' && lastPage !== currentFile) {
                return lastPage;
            }
            return 'daily-txn.html';
        }
    } catch (e) {}
    return 'index.html';
};

window.bizSmartBack = function(event) {
    if (event) event.preventDefault();
    const target = window.bizResolveBackTarget();
    try {
        if (window.history.length > 1 && document.referrer) {
            const refUrl = new URL(document.referrer);
            const refFile = (refUrl.pathname.split('/').pop() || '').split('?')[0];
            if (refUrl.origin === window.location.origin && refFile === target) {
                window.history.back();
                return false;
            }
        }
    } catch (e) {}
    window.location.href = target;
    return false;
};

// Attach triggers & unified mobile nav cleanly whether script runs before or after DOMContentLoaded
function bootstrapAuthUI() {
    initUnifiedMobileNav();

    const ctx = window.__bizAuthNavCtx;
    if (ctx && ctx.isPublicTool) {
        const backTarget = window.bizResolveBackTarget();
        document.querySelectorAll('a[href="index.html"]').forEach(link => {
            link.setAttribute('href', backTarget);
            link.addEventListener('click', window.bizSmartBack);
        });
    }

    const logoutTriggers = document.querySelectorAll('#logout-btn, .logout-trigger');
    logoutTriggers.forEach(btn => {
        btn.addEventListener('click', handleLogout);
    });

    // Bind login form if it exists
    const form = document.getElementById('login-form');
    if (form) {
        form.addEventListener('submit', handleLogin);
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapAuthUI);
} else {
    bootstrapAuthUI();
}

// Role-based global settings helper
window.getAppSetting = function(key, defaultValue = true) {
    const role = window.authGet('userRole') || 'user';
    let effectiveKey = key;
    if (role === 'user') {
        if (key === 'security_pin_enabled_add_entry') {
            effectiveKey = 'user_pin_add_entry';
        } else if (key === 'security_pin_enabled_daily_txn') {
            effectiveKey = 'user_pin_daily_txn';
        } else {
            effectiveKey = 'user_' + key;
        }
    }
    const val = localStorage.getItem(effectiveKey);
    if (val === null) {
        if (role === 'user') {
            const globalVal = localStorage.getItem(key);
            if (globalVal !== null) {
                return globalVal !== 'false';
            }
        }
        return defaultValue;
    }
    return val !== 'false';
};
