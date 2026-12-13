const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const db = require('./database');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const { writePsdBuffer } = require('ag-psd');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ limit: '50mb', extended: true }));

// Block direct public HTTP access to private signed agreement storage
app.use('/private_agreements', (req, res) => {
    res.status(403).json({ error: 'Direct access to private agreement vault is forbidden.' });
});

// Serve static files from the root directory
app.use(express.static(__dirname));

// --- API Endpoints ---

// 1. Entries
app.get('/api/entries', (req, res) => {
    db.all('SELECT * FROM entries ORDER BY date DESC', (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        // Parse details JSON string back to object
        const entries = rows.map(r => ({
            ...r,
            details: r.details ? JSON.parse(r.details) : {}
        }));
        res.json(entries);
    });
});

app.post('/api/entries', (req, res) => {
    const { date, description, category, income, expense, capital, withdrawal, net, details } = req.body;
    const detailsStr = details ? JSON.stringify(details) : '{}';

    // Check if entry for this date already exists for updating
    db.get('SELECT id FROM entries WHERE date = ?', [date], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });

        if (row) {
            // Update
            const query = `UPDATE entries SET 
                description = ?, category = ?, income = ?, expense = ?, 
                capital = ?, withdrawal = ?, net = ?, details = ? 
                WHERE date = ?`;
            db.run(query, [description, category, income, expense, capital, withdrawal, net, detailsStr, date], function(err) {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ message: 'Entry updated successfully', id: row.id });
            });
        } else {
            // Insert
            const query = `INSERT INTO entries (date, description, category, income, expense, capital, withdrawal, net, details)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
            db.run(query, [date, description, category, income, expense, capital, withdrawal, net, detailsStr], function(err) {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ message: 'Entry saved successfully', id: this.lastID });
            });
        }
    });
});

app.delete('/api/entries/:date', (req, res) => {
    db.run('DELETE FROM entries WHERE date = ?', [req.params.date], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'Entry deleted successfully', changes: this.changes });
    });
});

// 2. Credits
app.get('/api/credits', (req, res) => {
    db.all('SELECT * FROM credits ORDER BY date DESC', (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/credits', (req, res) => {
    const { customerId, amount, paid, date, description } = req.body;
    const query = `INSERT INTO credits (customerId, amount, paid, date, description) VALUES (?, ?, ?, ?, ?)`;
    db.run(query, [customerId, amount, paid, date, description], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'Credit record saved successfully', id: this.lastID });
    });
});

app.delete('/api/credits/:id', (req, res) => {
    db.run('DELETE FROM credits WHERE id = ?', [req.params.id], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'Credit record deleted successfully', changes: this.changes });
    });
});

// Update/Update multiple credits (bulk update)
app.put('/api/credits', (req, res) => {
    const credits = req.body;
    if (!Array.isArray(credits)) return res.status(400).json({ error: 'Expected an array of credits' });

    db.serialize(() => {
        db.run('BEGIN TRANSACTION');
        const stmt = db.prepare('UPDATE credits SET paid = ? WHERE id = ?');
        credits.forEach(c => {
            stmt.run(c.paid, c.id);
        });
        stmt.finalize();
        db.run('COMMIT', (err) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ message: 'Credits updated successfully' });
        });
    });
});

// 3. Customers
app.get('/api/customers', (req, res) => {
    db.all('SELECT * FROM customers ORDER BY name ASC', (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/customers', (req, res) => {
    const { name, phone, address } = req.body;
    const query = `INSERT INTO customers (name, phone, address) VALUES (?, ?, ?)`;
    db.run(query, [name, phone, address], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'Customer added successfully', id: this.lastID });
    });
});

app.delete('/api/customers/:id', (req, res) => {
    const customerId = req.params.id;
    db.serialize(() => {
        db.run('BEGIN TRANSACTION');
        db.run('DELETE FROM credits WHERE customerId = ?', [customerId]);
        db.run('DELETE FROM customers WHERE id = ?', [customerId], function(err) {
            if (err) {
                db.run('ROLLBACK');
                return res.status(500).json({ error: err.message });
            }
            db.run('COMMIT', (err) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ message: 'Customer and related credits deleted successfully' });
            });
        });
    });
});

// 4. Accounts
app.get('/api/accounts', (req, res) => {
    db.all('SELECT * FROM accounts ORDER BY created_at DESC', (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/accounts', (req, res) => {
    const { accountNumber, accountHolderName, accountType, openingDate, mobileNumber, address, idReference, nomineeName, status, remarks } = req.body;
    const query = `INSERT INTO accounts (accountNumber, accountHolderName, accountType, openingDate, mobileNumber, address, idReference, nomineeName, status, remarks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
    db.run(query, [accountNumber, accountHolderName, accountType, openingDate, mobileNumber, address, idReference, nomineeName, status, remarks], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'Account added successfully', id: this.lastID });
    });
});

app.put('/api/accounts/:id', (req, res) => {
    const accountId = req.params.id;
    const { accountNumber, accountHolderName, accountType, openingDate, mobileNumber, address, idReference, nomineeName, status, remarks } = req.body;
    const query = `UPDATE accounts SET accountNumber = ?, accountHolderName = ?, accountType = ?, openingDate = ?, mobileNumber = ?, address = ?, idReference = ?, nomineeName = ?, status = ?, remarks = ? WHERE id = ?`;
    db.run(query, [accountNumber, accountHolderName, accountType, openingDate, mobileNumber, address, idReference, nomineeName, status, remarks, accountId], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'Account updated successfully', changes: this.changes });
    });
});

app.delete('/api/accounts/:id', (req, res) => {
    db.run('DELETE FROM accounts WHERE id = ?', [req.params.id], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: 'Account deleted successfully', changes: this.changes });
    });
});

// Wipe All Data
app.delete('/api/all', (req, res) => {
    db.serialize(() => {
        db.run('BEGIN TRANSACTION');
        db.run('DELETE FROM entries');
        db.run('DELETE FROM credits');
        db.run('DELETE FROM accounts');
        db.run('DELETE FROM customers', function(err) {
            if (err) {
                db.run('ROLLBACK');
                return res.status(500).json({ error: err.message });
            }
            db.run('COMMIT', (err) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ message: 'All data wiped successfully' });
            });
        });
    });
});

// Bulk Import Data
app.post('/api/bulk', (req, res) => {
    const { entries, credits, customers } = req.body;
    
    db.serialize(() => {
        db.run('BEGIN TRANSACTION');
        
        // Clear existing data (optional, but usually preferred for a full restore)
        db.run('DELETE FROM entries');
        db.run('DELETE FROM credits');
        db.run('DELETE FROM customers');

        if (Array.isArray(entries)) {
            const stmt = db.prepare('INSERT INTO entries (id, date, description, category, income, expense, net, capital, withdrawal, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
            entries.forEach(e => {
                stmt.run(e.id, e.date, e.description, e.category, e.income, e.expense, e.net, e.capital, e.withdrawal, JSON.stringify(e.details));
            });
            stmt.finalize();
        }

        if (Array.isArray(credits)) {
            const stmt = db.prepare('INSERT INTO credits (id, customerId, amount, paid, date, note) VALUES (?, ?, ?, ?, ?, ?)');
            credits.forEach(c => {
                stmt.run(c.id, c.customerId, c.amount, c.paid, c.date, c.note || c.description);
            });
            stmt.finalize();
        }

        if (Array.isArray(customers)) {
            const stmt = db.prepare('INSERT INTO customers (id, name, phone, address) VALUES (?, ?, ?, ?)');
            customers.forEach(c => {
                stmt.run(c.id, c.name, c.phone, c.address);
            });
            stmt.finalize();
        }

        db.run('COMMIT', (err) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ message: 'Data imported successfully' });
        });
    });
});

// --- Image Compression Endpoint ---
app.post('/api/compress-image', async (req, res) => {
    try {
        const { imageBase64, width, height, maintainAspectRatio, format, targetSizeKb } = req.body;
        if (!imageBase64) return res.status(400).json({ error: 'No image provided' });

        const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, '');
        const imageBuffer = Buffer.from(base64Data, 'base64');
        
        // 1. Initial Resizing
        let img = sharp(imageBuffer);
        const parsedWidth = width ? parseInt(width) : null;
        const parsedHeight = height ? parseInt(height) : null;
        
        if (parsedWidth || parsedHeight) {
            const resizeOpts = {
                fit: maintainAspectRatio ? 'inside' : 'fill'
            };
            if (parsedWidth) resizeOpts.width = parsedWidth;
            if (parsedHeight) resizeOpts.height = parsedHeight;
            img = img.resize(resizeOpts);
        }

        // We pre-render the resized image so we don't recalculate scaling repeatedly
        const resizedBuffer = await img.toBuffer();
        
        // 2. Compression Logic if targetSizeKb is provided
        const outFormat = (format && ['jpeg', 'png', 'webp'].includes(format.toLowerCase())) ? format.toLowerCase() : 'jpeg';
        
        if (!targetSizeKb || isNaN(targetSizeKb)) {
            // No compression target, just convert formats
            const finalBuf = await sharp(resizedBuffer).toFormat(outFormat).toBuffer();
            const finalMeta = await sharp(finalBuf).metadata();
            return res.json({
                base64: `data:image/${outFormat};base64,${finalBuf.toString('base64')}`,
                sizeKb: (finalBuf.length / 1024).toFixed(2),
                width: finalMeta.width,
                height: finalMeta.height
            });
        }

        const targetBytes = targetSizeKb * 1024;
        const tolerance = 2 * 1024; // +/- 2KB
        
        let minQ = 1;
        let maxQ = 100;
        let bestBuffer = null;
        let bestSize = Infinity;
        let attempts = 0;
        let bestQuality = 100;

        // Binary search for optimal quality
        while (minQ <= maxQ && attempts < 10) {
            let quality = Math.floor((minQ + maxQ) / 2);
            let currentBuffer;

            // Generate buffer with current quality
            if (outFormat === 'png') {
                currentBuffer = await sharp(resizedBuffer).png({ quality, effort: 1, palette: true }).toBuffer();
            } else if (outFormat === 'webp') {
                currentBuffer = await sharp(resizedBuffer).webp({ quality }).toBuffer();
            } else {
                currentBuffer = await sharp(resizedBuffer).jpeg({ quality }).toBuffer();
            }

            let size = currentBuffer.length;
            
            // Prefer tracking the best match so far
            if (Math.abs(size - targetBytes) < Math.abs(bestSize - targetBytes)) {
                bestBuffer = currentBuffer;
                bestSize = size;
                bestQuality = quality;
            }

            if (size > targetBytes) {
                maxQ = quality - 1; // Too large -> lower quality
            } else if (size < targetBytes - tolerance) {
                minQ = quality + 1; // Too small -> increase quality
            } else {
                // Hit the exact target within tolerance
                break;
            }
            attempts++;
        }

        // 3. Smart Handling: Resolving impossibly strict sizes by dynamic scaling
        let warning = null;
        if (bestSize > targetBytes + tolerance) {
            warning = "Target size too strict for given dimensions. Image dimensions were reduced automatically perfectly fit target KB limit.";
            let scale = 0.9;
            let fallbackAttempts = 0;
            const originalMeta = await sharp(bestBuffer).metadata();
            
            while (bestSize > targetBytes + tolerance && fallbackAttempts < 6 && scale > 0.1) {
                const newWidth = Math.max(10, Math.floor(originalMeta.width * scale));
                const currentBuffer = await sharp(bestBuffer)
                    .resize({ width: newWidth })
                    // retain the lowest possible quality
                    .toFormat(outFormat, outFormat === 'png' ? { quality: 1, palette: true } : { quality: 1 })
                    .toBuffer();
                
                let size = currentBuffer.length;
                if (Math.abs(size - targetBytes) < Math.abs(bestSize - targetBytes) || size < bestSize) {
                    bestBuffer = currentBuffer;
                    bestSize = size;
                }
                if (size <= targetBytes + tolerance) break;
                scale -= 0.15;
                fallbackAttempts++;
            }
        }

        const finalMeta = await sharp(bestBuffer).metadata();

        res.json({
            base64: `data:image/${outFormat};base64,${bestBuffer.toString('base64')}`,
            sizeKb: (bestBuffer.length / 1024).toFixed(2),
            width: finalMeta.width,
            height: finalMeta.height,
            qualityAchieved: bestQuality,
            warning: warning
        });
        
    } catch (err) {
        console.error("Compression Error:", err);
        res.status(500).json({ error: 'Failed to process image: ' + err.message });
    }
});

// PSD Generation Endpoint for Passport Maker
app.post('/api/generate-passport-psd', async (req, res) => {
    try {
        const { imageBase64, imagesBase64, pageSize, count, cutLines } = req.body;
        
        const rawPhotos = [];
        
        const processImage = async (base64) => {
            const base64Data = base64.replace(/^data:image\/\w+;base64,/, '');
            const imageBuffer = Buffer.from(base64Data, 'base64');
            const resizedImage = await sharp(imageBuffer)
                .resize(413, 531, { fit: 'fill' })
                .toBuffer();
            const borderedImageBuffer = await sharp(resizedImage)
                .extend({
                    top: 3, bottom: 3, left: 3, right: 3,
                    background: { r: 0, g: 0, b: 0, alpha: 1 } 
                })
                .toBuffer();
            const borderedImageObj = await sharp(borderedImageBuffer)
                .ensureAlpha()
                .raw()
                .toBuffer({ resolveWithObject: true });
            return new Uint8Array(borderedImageObj.data);
        };

        if (imagesBase64 && Array.isArray(imagesBase64) && imagesBase64.length > 0) {
            for (const imgBase of imagesBase64) {
                if (imgBase) {
                    const rawData = await processImage(imgBase);
                    rawPhotos.push(rawData);
                }
            }
        } else if (imageBase64) {
            const rawData = await processImage(imageBase64);
            rawPhotos.push(rawData);
        }

        if (rawPhotos.length === 0) {
            return res.status(400).json({ error: 'No images provided' });
        }
            
        const photoWidth = 419;
        const photoHeight = 537;

        const getActiveRawData = (photoIndex) => {
            if (rawPhotos.length >= 2) {
                return photoIndex < (count / 2) ? rawPhotos[0] : rawPhotos[1];
            }
            return rawPhotos[0];
        };

        // Dimensions
        let pageWidth = 1800; // Landscape 4x6 by default
        let pageHeight = 1200;
        let cols = 4;
        let rows = 2;
        
        let startX = 32;
        let startY = 53;
        
        if (pageSize === 'a4') {
            pageWidth = 2480;
            pageHeight = 3508;
            cols = Math.min(count, 5);
            rows = Math.ceil(count / 5) || 1;
            startX = 112; 
            startY = 43; 
        } else {
            // 4x6 inch (Landscape 1800x1200)
            rows = Math.min(count, 2);
            cols = Math.ceil(count / 2) || 1;
            startX = 32;
            startY = 53;
        }
        
        const gap = pageSize === 'a4' ? 40 : 20; 
        
        const totalContentWidth = (cols * photoWidth) + ((cols - 1) * gap);
        const totalContentHeight = (rows * photoHeight) + ((rows - 1) * gap);

        const psdData = {
             width: pageWidth,
             height: pageHeight,
             imageResources: {
                 resolutionInfo: {
                     horizontalResolution: 300,
                     horizontalResolutionUnit: 'PPI',
                     widthUnit: 'Inches',
                     verticalResolution: 300,
                     verticalResolutionUnit: 'PPI',
                     heightUnit: 'Inches'
                 }
             },
             children: []
        };
        
        // Background layer
        const bgRawData = new Uint8Array(pageWidth * pageHeight * 4);
        bgRawData.fill(255); 
        psdData.children.push({
             name: 'Background',
             left: 0, top: 0, right: pageWidth, bottom: pageHeight,
             imageData: { width: pageWidth, height: pageHeight, data: bgRawData }
        });

        // Photo layers
        let currentPhoto = 0;
        if (pageSize === 'a4') {
            for (let r = 0; r < rows; r++) {
                 for (let c = 0; c < cols; c++) {
                     if (currentPhoto >= count) break;
                     const x = startX + c * (photoWidth + gap);
                     const y = startY + r * (photoHeight + gap);
                     psdData.children.push({
                         name: `Photo ${currentPhoto + 1}`,
                         left: x, top: y, right: x + photoWidth, bottom: y + photoHeight,
                         imageData: { width: photoWidth, height: photoHeight, data: getActiveRawData(currentPhoto) }
                     });
                     currentPhoto++;
                 }
            }
        } else {
            for (let c = 0; c < cols; c++) {
                 for (let r = 0; r < rows; r++) {
                     if (currentPhoto >= count) break;
                     const x = startX + c * (photoWidth + gap);
                     const y = startY + r * (photoHeight + gap);
                     psdData.children.push({
                         name: `Photo ${currentPhoto + 1}`,
                         left: x, top: y, right: x + photoWidth, bottom: y + photoHeight,
                         imageData: { width: photoWidth, height: photoHeight, data: getActiveRawData(currentPhoto) }
                     });
                     currentPhoto++;
                 }
            }
        }
        
        // Optional Cut Lines
        if (cutLines) {
             const linesRawData = new Uint8Array(pageWidth * pageHeight * 4); 
             linesRawData.fill(0);
             
             const drawHorizontalLine = (y, minX, maxX) => {
                 for(let x=minX; x<maxX; x++) {
                     const idx = (y * pageWidth + x) * 4;
                     linesRawData[idx] = 200; 
                     linesRawData[idx+1] = 200; 
                     linesRawData[idx+2] = 200; 
                     linesRawData[idx+3] = 255; 
                 }
             };
             const drawVerticalLine = (x, minY, maxY) => {
                 for(let y=minY; y<maxY; y++) {
                     const idx = (y * pageWidth + x) * 4;
                     linesRawData[idx] = 200; 
                     linesRawData[idx+1] = 200;
                     linesRawData[idx+2] = 200;
                     linesRawData[idx+3] = 255;
                 }
             };
             
             // Draw vertical lines in gaps
             for (let c = 1; c < cols; c++) {
                 const xGapCenter = startX + c * photoWidth + (c - 1) * gap + Math.floor(gap / 2);
                 drawVerticalLine(xGapCenter, startY, startY + totalContentHeight);
             }
             // Draw horizontal lines in gaps
             for (let r = 1; r < rows; r++) {
                 const yGapCenter = startY + r * photoHeight + (r - 1) * gap + Math.floor(gap / 2);
                 // If the last row is partially filled, the horizontal cut line should only go as far as needed
                 // But drawing it across the bounding 'cols' width is clean enough
                 drawHorizontalLine(yGapCenter, startX, startX + totalContentWidth);
             }
             
             psdData.children.push({
                  name: 'Cut Guides',
                  left: 0, top: 0, right: pageWidth, bottom: pageHeight,
                  imageData: { width: pageWidth, height: pageHeight, data: linesRawData }
             });
        }
        
        const buffer = writePsdBuffer(psdData);
        
        res.setHeader('Content-Type', 'image/vnd.adobe.photoshop');
        res.setHeader('Content-Disposition', 'attachment; filename="passport-layout.psd"');
        res.send(buffer);
        
    } catch (e) {
        console.error("Error generating PSD:", e);
        res.status(500).json({ error: e.message });
    }
});

// --- Manage EMI Server-Side Validation Endpoints ---
app.get('/api/emi/health', (req, res) => {
    res.json({ ok: true, module: 'manage-emi' });
});

app.post('/api/emi/validate-finance', (req, res) => {
    try {
        const { customerId, productId, productPrice, downPayment, interestRate, tenure, interestType, rateMode, fees, dealerPayout } = req.body || {};
        const price = Number(productPrice);
        const dp = Number(downPayment || 0);
        const rate = Number(interestRate || 0);
        const n = parseInt(tenure, 10);
        const f = fees || {};
        const totalFees = Math.round(((Number(f.documentationFee || 0) + Number(f.deviceLockFee || 0) + Number(f.autoCollectionFee || 0) + Number(f.financeProcessingFee || 0)) + Number.EPSILON) * 100) / 100;
        const feeTreatment = String(f.feeTreatment || 'UPFRONT').toUpperCase();
        const feePaymentMode = String(f.feePaymentMode || 'CASH').toUpperCase();
        const feeOnlineAccount = String(f.feeOnlineAccount || '').trim();
        const allowedOnlineAccounts = ['online(parsu)', 'online(dalai)', 'online(shop)'];

        if (!customerId || !productId) return res.status(400).json({ error: 'Customer and Product are required.' });
        if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'Product Price must be > 0.' });
        if (!Number.isFinite(dp) || dp < 0 || dp >= price) return res.status(400).json({ error: 'Down Payment must be >= 0 and < Product Price.' });
        if (!Number.isFinite(totalFees) || totalFees < 0) return res.status(400).json({ error: 'Processing fees cannot be negative.' });
        if (feeTreatment === 'UPFRONT' && totalFees > 0 && feePaymentMode === 'ONLINE' && !allowedOnlineAccounts.includes(feeOnlineAccount)) {
            return res.status(400).json({ error: 'Upfront fee Online account must be online(parsu), online(dalai), or online(shop).' });
        }
        if (dealerPayout && dealerPayout.enabled) {
            const dAmt = Number(dealerPayout.amount || 0);
            const dMode = String(dealerPayout.mode || 'CASH').toUpperCase();
            if (!Number.isFinite(dAmt) || dAmt < 0) return res.status(400).json({ error: 'Shop payout amount cannot be negative.' });
            if (dAmt > 0 && dMode === 'ONLINE' && !allowedOnlineAccounts.includes(String(dealerPayout.onlineAccount || '').trim())) {
                return res.status(400).json({ error: 'Shop payout Online account must be online(parsu), online(dalai), or online(shop).' });
            }
        }
        if (!Number.isFinite(rate) || rate < 0 || rate > 200) return res.status(400).json({ error: 'Invalid Interest Rate.' });
        if (!Number.isInteger(n) || n < 1 || n > 360) return res.status(400).json({ error: 'Tenure must be 1 to 360 installments.' });
        if (interestType && !['FLAT', 'REDUCING'].includes(String(interestType).toUpperCase())) {
            return res.status(400).json({ error: 'Invalid interestType.' });
        }
        if (rateMode && !['ANNUAL', 'MONTHLY'].includes(String(rateMode).toUpperCase())) {
            return res.status(400).json({ error: 'Invalid rateMode.' });
        }
        const financePrincipal = Math.round(((price - dp + (feeTreatment === 'FINANCE' ? totalFees : 0)) + Number.EPSILON) * 100) / 100;
        res.json({ validated: true, totalFees, financePrincipal });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/emi/validate-payment', (req, res) => {
    try {
        const { accountId, amount, mode, onlineAccount, paymentDate, referenceNo } = req.body || {};
        const amt = Number(amount);
        const m = String(mode || '').toUpperCase();
        const allowedOnlineAccounts = ['online(parsu)', 'online(dalai)', 'online(shop)'];
        if (!accountId) return res.status(400).json({ error: 'Finance Account ID is required.' });
        if (!Number.isFinite(amt) || amt <= 0) return res.status(400).json({ error: 'Payment amount must be > 0.' });
        if (!['CASH', 'ONLINE', 'UPI', 'BANK'].includes(m)) return res.status(400).json({ error: 'Invalid payment mode.' });
        if (m === 'ONLINE' && !allowedOnlineAccounts.includes(String(onlineAccount || '').trim())) {
            return res.status(400).json({ error: 'Online account must be one of online(parsu), online(dalai), online(shop).' });
        }
        if ((m === 'UPI' || m === 'BANK') && !String(referenceNo || '').trim()) {
            return res.status(400).json({ error: `Reference/UTR number is required for ${m} collections.` });
        }
        if (paymentDate && !/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
            return res.status(400).json({ error: 'Invalid payment date format (YYYY-MM-DD).' });
        }
        res.json({ validated: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- Manage EMI Agreements Persistent Storage & Immutability APIs ---
function writePrivateAgreementFile(accountCode, filename, dataUri) {
    if (!dataUri || !String(dataUri).includes(',')) return '';
    const safeAcc = String(accountCode || 'GENERAL').replace(/[^a-zA-Z0-9_-]/g, '_');
    const safeFile = String(filename || 'agreement.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
    const dir = path.join(__dirname, 'private_agreements', safeAcc);
    fs.mkdirSync(dir, { recursive: true });
    const fullPath = path.join(dir, safeFile);
    const b64 = String(dataUri).split(',')[1];
    fs.writeFileSync(fullPath, Buffer.from(b64, 'base64'));
    return fullPath;
}

app.get('/api/emi/agreements', (req, res) => {
    db.all('SELECT * FROM emi_agreements ORDER BY generatedAt DESC', (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

app.post('/api/emi/agreements/store', (req, res) => {
    try {
        const { agreement, documents = [], audit } = req.body || {};
        if (!agreement || !agreement.id || !agreement.agreementNumber || !agreement.accountId) {
            return res.status(400).json({ error: 'Invalid agreement payload.' });
        }
        db.get('SELECT status, signedDocId FROM emi_agreements WHERE id = ?', [agreement.id], (err, existing) => {
            if (err) return res.status(500).json({ error: err.message });
            if (existing && existing.status === 'FULLY_SIGNED' && Number(agreement.version || 1) <= 1 && !req.body.allowVersionAppend) {
                return res.status(409).json({ error: 'Signed agreements cannot be overwritten.' });
            }

            const nowIso = new Date().toISOString();
            db.serialize(() => {
                db.run(
                    `INSERT OR REPLACE INTO emi_agreements (id, agreementNumber, accountId, accountCode, customerId, customerName, agreementDate, status, version, snapshotJson, officeDocId, customerDocId, signedDocId, reprintCount, generatedBy, generatedAt, signedByUser, signedAt, updatedAt)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        agreement.id,
                        agreement.agreementNumber,
                        agreement.accountId,
                        agreement.accountCode || '',
                        agreement.customerId || '',
                        agreement.customerName || '',
                        agreement.agreementDate || nowIso.slice(0, 10),
                        agreement.status || 'GENERATED',
                        Number(agreement.version || 1),
                        JSON.stringify(agreement.snapshot || {}),
                        agreement.officeDocId || '',
                        agreement.customerDocId || '',
                        (existing && existing.signedDocId) || agreement.signedDocId || '',
                        Number(agreement.reprintCount || 0),
                        agreement.generatedBy || '',
                        agreement.generatedAt || nowIso,
                        agreement.signedByUser || '',
                        agreement.signedAt || '',
                        nowIso
                    ]
                );

                for (const d of documents) {
                    const diskPath = writePrivateAgreementFile(agreement.accountCode || agreement.accountId, d.filename, d.pdfDataUri);
                    db.run(
                        `INSERT OR IGNORE INTO emi_agreement_documents (id, agreementId, agreementNumber, accountId, copyType, filename, mimeType, pdfDataUri, diskPath, sizeBytes, version, isSignedOriginal, createdBy, createdAt)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                            d.id,
                            agreement.id,
                            agreement.agreementNumber,
                            agreement.accountId,
                            d.copyType,
                            d.filename,
                            d.mimeType || 'application/pdf',
                            d.pdfDataUri || '',
                            diskPath,
                            Number(d.sizeBytes || 0),
                            Number(d.version || 1),
                            d.isSignedOriginal ? 1 : 0,
                            d.createdBy || '',
                            d.createdAt || nowIso
                        ]
                    );
                }

                if (audit && audit.id) {
                    db.run(
                        `INSERT OR IGNORE INTO emi_agreement_audit (id, agreementId, action, summary, actor, timestamp) VALUES (?, ?, ?, ?, ?, ?)`,
                        [audit.id, agreement.id, audit.action || 'STORE_AGREEMENT', audit.summary || '', audit.actor || '', audit.timestamp || nowIso]
                    );
                }
            });
            res.json({ stored: true, agreementId: agreement.id, agreementNumber: agreement.agreementNumber });
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/emi/agreements/:id/status', (req, res) => {
    const id = req.params.id;
    const { status, actor, signedDoc, reason } = req.body || {};
    const valid = ['GENERATED', 'PENDING_SIGNATURE', 'PARTIALLY_SIGNED', 'FULLY_SIGNED', 'CANCELLED'];
    const nextSt = String(status || '').toUpperCase();
    if (!valid.includes(nextSt)) return res.status(400).json({ error: 'Invalid agreement status.' });

    db.get('SELECT * FROM emi_agreements WHERE id = ?', [id], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.status(404).json({ error: 'Agreement not found.' });
        if (row.status === 'FULLY_SIGNED' && nextSt !== 'FULLY_SIGNED') {
            return res.status(409).json({ error: 'Fully signed agreements are immutable and cannot be reverted or cancelled.' });
        }

        const nowIso = new Date().toISOString();
        const nextSignedId = (signedDoc && signedDoc.id) ? signedDoc.id : (row.signedDocId || '');
        if (signedDoc && signedDoc.id) {
            const diskPath = writePrivateAgreementFile(row.accountCode || row.accountId, signedDoc.filename, signedDoc.pdfDataUri);
            db.run(
                `INSERT OR IGNORE INTO emi_agreement_documents (id, agreementId, agreementNumber, accountId, copyType, filename, mimeType, pdfDataUri, diskPath, sizeBytes, version, isSignedOriginal, createdBy, createdAt)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
                [signedDoc.id, id, row.agreementNumber, row.accountId, 'SIGNED_ORIGINAL', signedDoc.filename, signedDoc.mimeType || 'application/pdf', signedDoc.pdfDataUri || '', diskPath, Number(signedDoc.sizeBytes || 0), Number(row.version || 1), actor || '', nowIso]
            );
        }

        db.run(
            `UPDATE emi_agreements SET status = ?, signedDocId = ?, signedByUser = COALESCE(NULLIF(?, ''), signedByUser), signedAt = COALESCE(NULLIF(?, ''), signedAt), updatedAt = ? WHERE id = ?`,
            [nextSt, nextSignedId, nextSt === 'FULLY_SIGNED' ? (actor || '') : '', nextSt === 'FULLY_SIGNED' ? nowIso : '', nowIso, id],
            (uErr) => {
                if (uErr) return res.status(500).json({ error: uErr.message });
                const audId = `AAUD-${Date.now()}`;
                db.run(
                    `INSERT INTO emi_agreement_audit (id, agreementId, action, summary, actor, timestamp) VALUES (?, ?, 'STATUS_CHANGE', ?, ?, ?)`,
                    [audId, id, `Status changed ${row.status} -> ${nextSt}${reason ? ' (' + reason + ')' : ''}`, actor || 'System', nowIso]
                );
                res.json({ updated: true, status: nextSt, signedDocId: nextSignedId });
            }
        );
    });
});

app.get('/api/emi/agreements/:id/document/:copyType', (req, res) => {
    const { id, copyType } = req.params;
    db.get(
        `SELECT * FROM emi_agreement_documents WHERE agreementId = ? AND copyType = ? ORDER BY version DESC, createdAt DESC LIMIT 1`,
        [id, String(copyType).toUpperCase()],
        (err, docRow) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!docRow) return res.status(404).json({ error: 'Agreement document copy not found.' });
            if (docRow.pdfDataUri && docRow.pdfDataUri.includes(',')) {
                const b64 = docRow.pdfDataUri.split(',')[1];
                res.setHeader('Content-Type', docRow.mimeType || 'application/pdf');
                res.setHeader('Content-Disposition', `attachment; filename="${docRow.filename}"`);
                return res.send(Buffer.from(b64, 'base64'));
            }
            if (docRow.diskPath && fs.existsSync(docRow.diskPath)) {
                return res.download(docRow.diskPath, docRow.filename);
            }
            return res.status(404).json({ error: 'PDF content unavailable.' });
        }
    );
});

app.delete('/api/emi/agreements/:id', (req, res) => {
    db.get('SELECT status, signedDocId FROM emi_agreements WHERE id = ?', [req.params.id], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.status(404).json({ error: 'Agreement not found.' });
        return res.status(403).json({ error: 'Agreement deletion is blocked to preserve financial audit records.' });
    });
});

// Proxy AiSensy WhatsApp Campaign v2 API cleanly from backend when Express is active
app.post('/api/aisensy/send-campaign', async (req, res) => {
    try {
        const body = req.body || {};
        const apiKey = String(body.apiKey || '').trim();
        const campaignName = String(body.campaignName || '').trim();
        const destination = String(body.destination || '').trim();
        if (!apiKey || !campaignName || !destination) {
            return res.status(400).json({ error: 'apiKey, campaignName, and destination are required.' });
        }
        const upstream = await fetch('https://backend.aisensy.com/campaign/t1/api/v2', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                apiKey,
                campaignName,
                destination,
                userName: String(body.userName || 'Customer'),
                source: String(body.source || 'D.N. Mobile Finance Portal'),
                templateParams: Array.isArray(body.templateParams) ? body.templateParams.map(String) : []
            })
        });
        const text = await upstream.text();
        let data = {};
        try { data = JSON.parse(text); } catch { data = { raw: text }; }
        return res.status(upstream.status).json(data);
    } catch (err) {
        return res.status(502).json({ error: err.message || 'AiSensy proxy request failed.' });
    }
});

// Root endpoint redirect to index.html
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});
