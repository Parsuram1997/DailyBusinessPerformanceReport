const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.resolve(__dirname, 'database.sqlite');
const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
        console.error('Error opening database:', err.message);
    } else {
        console.log('Connected to the SQLite database.');
        createTables();
    }
});

function createTables() {
    db.serialize(() => {
        // Entries table
        db.run(`CREATE TABLE IF NOT EXISTS entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            date TEXT NOT NULL,
            description TEXT,
            category TEXT,
            income REAL,
            expense REAL,
            capital REAL,
            withdrawal REAL,
            net REAL,
            details TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, (err) => {
            if (err) console.error('Error creating entries table:', err.message);
        });

        // Credits table
        db.run(`CREATE TABLE IF NOT EXISTS credits (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            customerId INTEGER,
            amount REAL,
            paid REAL,
            date TEXT,
            description TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, (err) => {
            if (err) console.error('Error creating credits table:', err.message);
        });

        // Customers table
        db.run(`CREATE TABLE IF NOT EXISTS customers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            phone TEXT,
            address TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, (err) => {
            if (err) console.error('Error creating customers table:', err.message);
        });

        // Accounts table
        db.run(`CREATE TABLE IF NOT EXISTS accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            accountNumber TEXT UNIQUE NOT NULL,
            accountHolderName TEXT NOT NULL,
            accountType TEXT,
            openingDate TEXT,
            mobileNumber TEXT,
            address TEXT,
            idReference TEXT,
            nomineeName TEXT,
            status TEXT DEFAULT 'Active',
            remarks TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`, (err) => {
            if (err) console.error('Error creating accounts table:', err.message);
        });

        // EMI Agreements table
        db.run(`CREATE TABLE IF NOT EXISTS emi_agreements (
            id TEXT PRIMARY KEY,
            agreementNumber TEXT UNIQUE NOT NULL,
            accountId TEXT NOT NULL,
            accountCode TEXT,
            customerId TEXT NOT NULL,
            customerName TEXT,
            agreementDate TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'GENERATED',
            version INTEGER NOT NULL DEFAULT 1,
            snapshotJson TEXT NOT NULL,
            officeDocId TEXT,
            customerDocId TEXT,
            signedDocId TEXT,
            reprintCount INTEGER NOT NULL DEFAULT 0,
            generatedBy TEXT,
            generatedAt TEXT,
            signedByUser TEXT,
            signedAt TEXT,
            updatedAt TEXT
        )`, (err) => {
            if (err) console.error('Error creating emi_agreements table:', err.message);
        });

        // EMI Agreement Documents table (Office Copy, Customer Copy, Signed Original PDFs)
        db.run(`CREATE TABLE IF NOT EXISTS emi_agreement_documents (
            id TEXT PRIMARY KEY,
            agreementId TEXT NOT NULL,
            agreementNumber TEXT NOT NULL,
            accountId TEXT NOT NULL,
            copyType TEXT NOT NULL,
            filename TEXT NOT NULL,
            mimeType TEXT DEFAULT 'application/pdf',
            pdfDataUri TEXT,
            diskPath TEXT,
            sizeBytes INTEGER DEFAULT 0,
            version INTEGER DEFAULT 1,
            isSignedOriginal INTEGER DEFAULT 0,
            createdBy TEXT,
            createdAt TEXT
        )`, (err) => {
            if (err) console.error('Error creating emi_agreement_documents table:', err.message);
        });

        // EMI Agreement Audit Trail
        db.run(`CREATE TABLE IF NOT EXISTS emi_agreement_audit (
            id TEXT PRIMARY KEY,
            agreementId TEXT NOT NULL,
            action TEXT NOT NULL,
            summary TEXT,
            actor TEXT,
            timestamp TEXT
        )`, (err) => {
            if (err) console.error('Error creating emi_agreement_audit table:', err.message);
        });
    });
}

module.exports = db;
