/* =========================================
   nanoVM - Message Encoder/Decoder
   ========================================= */

const COOKIE_NAME = "NanoVM_Auth";
const PREFERRED_RPC = "https://rpc.nano.to/?key=RPC-KEY-87745B580D8F4B79963803B7F8C5D1";
let activeRpcUrl = PREFERRED_RPC; 
let availableNodes = [];

// --- HELPER FUNCTIONS ---
const parsePendingBlocks = (res) => {
    if (!res.blocks || typeof res.blocks !== 'object' || Array.isArray(res.blocks)) return [];
    return Object.entries(res.blocks).map(([hash, data]) => ({ hash, amount: data.amount }));
};

// --- PRECISION-SAFE NANO/RAW CONVERSION ---
function nanoToRawString(nanoStr) {
    if (!nanoStr.includes('.')) return nanoStr + '0'.repeat(30);
    const [whole, decimal] = nanoStr.split('.');
    const paddedDecimal = decimal.padEnd(30, '0').slice(0, 30);
    return (whole + paddedDecimal).replace(/^0+/, '') || '0';
}

function rawToNanoString(rawStr) {
    const padded = rawStr.padStart(31, '0');
    const whole = padded.slice(0, -30).replace(/^0+/, '') || '0';
    return whole + '.' + padded.slice(-30);
}

// --- POW HELPER ---
// WebGL PoW (local GPU-based, no external dependency)
function webglPoW(hash) {
    return new Promise((resolve, reject) => {
        if (typeof window.NanoWebglPow !== 'function') {
            return reject(new Error('WebGL PoW not available'));
        }
        
        let resolved = false;
        const timeout = setTimeout(() => {
            if (!resolved) {
                resolved = true;
                reject(new Error('WebGL PoW timeout'));
            }
        }, 60000); // 60s timeout for local PoW
        
        try {
            window.NanoWebglPow(hash, (work) => {
                if (!resolved) {
                    resolved = true;
                    clearTimeout(timeout);
                    resolve(work);
                }
            }, (frames) => {
                // Progress callback - return true to abort
                return resolved;
            });
        } catch (e) {
            if (!resolved) {
                resolved = true;
                clearTimeout(timeout);
                reject(e);
            }
        }
    });
}

// RPC PoW fallback
async function tryNodePoW(nodeUrl, hash) {
    const res = await fetch(nodeUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'work_generate', hash })
    });
    const data = await res.json();
    if (data.work) return data.work;
    throw new Error(data.error || 'No work');
}

async function generateWork(hash) {
    // First try WebGL local PoW (GPU-based)
    try {
        log("<span style='color:var(--neon-cyan)'>⚡ Generating PoW locally (WebGL)...</span>");
        const work = await webglPoW(hash);
        if (work) {
            log(`<span style='color:var(--neon-green)'>✓ PoW via WebGL (local)</span>`);
            return work;
        }
    } catch(e) {
        log(`<span style='color:orange'>WebGL PoW failed: ${e.message}, trying RPC...</span>`);
    }
    
    // Fallback: Try preferred RPC
    try {
        const work = await Promise.race([
            tryNodePoW(PREFERRED_RPC, hash),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 15000))
        ]);
        if (work) {
            log(`<span style='color:var(--neon-green)'>✓ PoW via rpc.nano.to</span>`);
            return work;
        }
    } catch(e) {
        // Silent fail, try other nodes
    }
    
    // Fallback: Try other nodes from nodes.txt
    for (const nodeUrl of availableNodes) {
        if (nodeUrl === PREFERRED_RPC) continue;
        try {
            const work = await Promise.race([
                tryNodePoW(nodeUrl, hash),
                new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 10000))
            ]);
            if (work) {
                const shortUrl = nodeUrl.replace(/^https?:\/\//, '').split('/')[0];
                log(`<span style='color:var(--neon-green)'>✓ PoW via ${shortUrl}</span>`);
                return work;
            }
        } catch(e) {
            // Silent fail, try next
        }
    }
    
    throw new Error("All PoW sources failed");
}

// --- NODE SELECTOR ---
async function initNodeSelector() {
    const selector = document.getElementById('nodeSelector');
    const pingBtn = document.getElementById('btnPingNode');

    try {
        const res = await fetch('nodes.txt');
        if (!res.ok) throw new Error("nodes.txt not found");
        const text = await res.text();
        availableNodes = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0 && !l.startsWith('#'));
        
        if (availableNodes.length > 0) {
            selector.innerHTML = ""; 
            availableNodes.forEach((url, index) => {
                const opt = document.createElement('option');
                opt.value = url; opt.textContent = url;
                if (index === 0) { opt.selected = true; activeRpcUrl = url; }
                selector.appendChild(opt);
            });
            log(`Loaded ${availableNodes.length} nodes. Active: ${activeRpcUrl}`);
        }
    } catch (e) {
        selector.innerHTML = `<option value="${activeRpcUrl}">Default (Rainstorm)</option>`;
        log("nodes.txt not found, using default.");
    }

    selector.onchange = () => {
        activeRpcUrl = selector.value;
        log(`Switched Network Node to: ${activeRpcUrl}`);
        if(myWallet) myWallet.refreshBalance();
    };

    pingBtn.onclick = async () => {
        log("Pinging...");
        const pingEl = document.getElementById('pingResult');
        try { 
            const res = await rpc('version', {}); 
            log(`Node OK: ${res.node_vendor}`); 
            pingEl.textContent = "Node Online";
        } catch(e) { 
            log("Node Offline."); 
            pingEl.textContent = "Node Offline";
        }
        pingEl.style.display = 'block';
    };
}

/* =========================================
   WALLET MANAGER
   ========================================= */
class WalletManager {
    constructor() {
        this.wallet = null; 
        this.mnemonic = null;
        this.type = "LEGACY";
        this.balance = "0";
        this.frontier = null;
        this.rep = null; 
        this.isBusy = false; 
        this.abortFlag = false;
        this.syncInterval = null; 
    }

    async init() {
        document.getElementById('btnOpenWallet').onclick = () => this.openModal();
        document.getElementById('btnCloseWallet').onclick = () => this.closeModal();
        document.getElementById('btnWalletHelp').onclick = () => {
            const info = document.getElementById('walletSecurityInfo');
            info.style.display = info.style.display === 'none' ? 'block' : 'none';
        };
        document.getElementById('btnGenWallet').onclick = () => this.generateNew();
        document.getElementById('btnShowImport').onclick = () => this.showImportView();
        document.getElementById('btnConfirmImport').onclick = () => this.importWallet();
        document.getElementById('btnCancelImport').onclick = () => this.showStartupView();
        document.getElementById('btnShowSeed').onclick = () => this.revealSeed();
        document.getElementById('btnWithdrawMenu').onclick = () => {
            document.getElementById('walletTabOverview').style.display='none';
            document.getElementById('walletTabWithdraw').style.display='block';
        };
        document.getElementById('btnCancelWithdraw').onclick = () => {
            document.getElementById('walletTabWithdraw').style.display='none';
            document.getElementById('walletTabOverview').style.display='block';
        };
        document.getElementById('btnConfirmWithdraw').onclick = () => this.withdraw();
        document.getElementById('btnForceReceive').onclick = async () => {
            if (!this.wallet) { log("<span style='color:orange'>Open wallet first</span>"); return; }
            log("Checking for pending transactions...");
            await this.checkReceivable(true);
            log("✓ Receive check complete");
        };

        const stored = getCookie(COOKIE_NAME);
        if(stored) {
            try {
                const data = JSON.parse(stored);
                if(typeof data === 'string') this.loadWallet(data, 'LEGACY');
                else this.loadWallet(data.mnemonic, data.type);
            } catch(e) { this.loadWallet(stored, 'LEGACY'); }
        }
        this.startSync();
    }

    startSync() {
        if(this.syncInterval) clearInterval(this.syncInterval);
        this.abortFlag = false;
        this.syncInterval = setInterval(() => {
            if(!this.isBusy && !this.abortFlag) this.checkReceivable();
        }, 20000);
    }

    setBusy(busy) { this.isBusy = busy; }

    loadWallet(mnemonic, type) {
        try {
            this.mnemonic = mnemonic;
            this.type = type;
            if(type === 'LEGACY') this.wallet = NanocurrencyWeb.wallet.fromLegacyMnemonic(mnemonic);
            else this.wallet = NanocurrencyWeb.wallet.fromMnemonic(mnemonic);
            this.refreshBalance();
            this.updateUI();
        } catch(e) { alert("Wallet Load Error: " + e.message); }
    }

    generateNew() {
        const temp = NanocurrencyWeb.wallet.generate();
        this.loadWallet(temp.mnemonic, 'BIP39');
        this.save(); this.showDashboardView();
        log("New Identity Generated (BIP39).");
    }

    importWallet() {
        const seedInput = document.getElementById('importSeedInput').value.trim();
        const typeInput = document.getElementById('importDerivation').value;
        if(!seedInput || seedInput.split(' ').length < 24) return alert("Invalid Phrase.");
        this.loadWallet(seedInput, typeInput);
        this.save(); this.showDashboardView();
        log(`Identity Imported (${typeInput}).`);
    }

    save() { setSecureCookie(COOKIE_NAME, JSON.stringify({ mnemonic: this.mnemonic, type: this.type }), 365); this.updateUI(); }
    getAddress() { return this.wallet?.accounts?.[0]?.address || null; }

    openModal() {
        document.getElementById('walletModal').style.display = 'flex';
        if(this.wallet) this.showDashboardView();
        else this.showStartupView();
    }
    closeModal() { document.getElementById('walletModal').style.display = 'none'; document.getElementById('seedDisplayArea').style.display = 'none'; }
    
    showView(view) {
        ['Startup', 'Import', 'Dashboard'].forEach(v => 
            document.getElementById(`walletView${v}`).style.display = v === view ? 'block' : 'none');
        if (view === 'Import') document.getElementById('importSeedInput').value = '';
        if (view === 'Dashboard') {
            const addr = this.getAddress() || "Loading...";
            document.getElementById('walletAddrDisplay').value = addr;
            const qrDiv = document.getElementById('walletQr'); qrDiv.innerHTML = "";
            if(addr.startsWith("nano_")) new QRCode(qrDiv, { text: addr, width: 128, height: 128 });
        }
    }
    showStartupView() { this.showView('Startup'); }
    showImportView() { this.showView('Import'); }
    showDashboardView() { this.showView('Dashboard'); }
    revealSeed() { document.getElementById('seedDisplayArea').style.display='block'; document.getElementById('secretSeedBox').value = this.mnemonic; }

    async refreshBalance() {
        const addr = this.getAddress();
        if(!addr) return;
        try {
            const res = await rpc('account_info', { account: addr, representative: "true" });
            this.frontier = res.frontier;
            this.balance = NanocurrencyWeb.tools.convert(res.balance, 'RAW', 'NANO');
            this.rep = res.representative; 
        } catch(e) {
            if(this.balance === "0") {
                this.frontier = "0".repeat(64);
                this.rep = addr; 
            }
        }
        this.updateUI();
        if(document.getElementById('walletModal').style.display === 'flex') {
            document.getElementById('walletModalBalance').textContent = Number(this.balance).toFixed(6);
        }
    }

    updateUI() {
        const addr = this.getAddress();
        document.getElementById('myAddr').value = addr || "Init...";
        const balFmt = Number(this.balance).toFixed(6);
        document.getElementById('globalBalance').textContent = balFmt;
        const modalBal = document.getElementById('walletModalBalance');
        if(modalBal) modalBal.textContent = balFmt;
    }

    async checkReceivable(force = false) {
        if(!force && (this.isBusy || this.abortFlag)) return;
        const addr = this.getAddress();
        if(!addr) return;
        
        if(force) log(`Checking receivable for ${addr.slice(0,15)}...`);
        const wasBusy = this.isBusy;
        this.setBusy(true);
        
        try {
            let res;
            try { res = await rpc('receivable', { account: addr, count: 10, source: true }); }
            catch(e) { res = await rpc('pending', { account: addr, count: 10, source: true }); }
            if (Array.isArray(res.blocks)) return;
            const pendingBlocks = parsePendingBlocks(res);

            if(pendingBlocks.length > 0) {
                log(`<span style="color:var(--neon-green)">Receiving ${pendingBlocks.length} blocks...</span>`);
                for(let block of pendingBlocks) {
                    if(force) log(`Receiving ${block.hash.slice(0,8)}...`);
                    await this.receiveBlock(block.hash, block.amount);
                }
            } else if(force) {
                log("No pending blocks found");
            }
            await this.refreshBalance();
        } catch(e) {
            if(force) log(`<span style="color:red">Receive error: ${e.message}</span>`);
        } finally {
            if(!wasBusy) this.setBusy(false);
        }
    }

    async receiveBlock(sendHash, amountRaw) {
        const addr = this.getAddress();
        const publicKey = this.wallet.accounts[0].publicKey;
        
        let isOpen = false;
        try {
            const info = await rpc('account_info', { account: addr });
            if(info.frontier) this.frontier = info.frontier;
            if(info.representative) this.rep = info.representative;
            this.balance = NanocurrencyWeb.tools.convert(info.balance, 'RAW', 'NANO');
        } catch(e) {
            isOpen = true;
            this.frontier = publicKey;
            this.balance = "0";
            log("Opening account with first receive...");
        }

        let work = null;
        try { work = await generateWork(this.frontier); }
        catch(e) { log(`<span style="color:red">PoW Failed: ${e.message}</span>`); return; }

        const blockData = {
            walletBalanceRaw: nanoToRawString(this.balance),
            toAddress: addr,
            transactionHash: sendHash,
            amountRaw: amountRaw,
            frontier: isOpen ? publicKey : this.frontier,
            representativeAddress: this.rep || 'nano_1center16ci77qw5w69ww8sy4i4bfmgfhr81ydzpurm91cauj11jn6y3uc5y',
            work: work
        };

        const signedBlock = NanocurrencyWeb.block.receive(blockData, this.wallet.accounts[0].privateKey);
        
        try {
            const processRes = await rpc('process', { json_block: "true", subtype: "receive", block: signedBlock });
            if(processRes.hash) {
                this.frontier = processRes.hash;
                const added = NanocurrencyWeb.tools.convert(amountRaw, 'RAW', 'NANO');
                this.balance = (Number(this.balance) + Number(added)).toString();
                this.updateUI();
                log(`Received ${Number(added).toFixed(6)} NANO`);
            }
        } catch(e) {
            log(`<span style="color:red">Receive Error: ${e.message}</span>`);
        }
    }

    async withdraw() {
        const dest = document.getElementById('withdrawAddr').value;
        const amount = document.getElementById('withdrawAmount').value;
        if(!dest.startsWith("nano_")) return alert("Invalid Address");
        try {
            log("Generating Withdraw Block...");
            const hash = await this.signAndPublish(dest, amount);
            alert("Sent! Hash: " + hash); this.refreshBalance(); this.closeModal();
        } catch(e) { alert("Error: " + e.message); }
    }

    async signAndPublish(toAddress, amountNano, retryCount = 0) {
        if (retryCount === 0) this.setBusy(true);

        try {
            const fromAddress = this.getAddress();
            if (!fromAddress) throw new Error("Wallet not initialized");

            try {
                const info = await rpc('account_info', { account: fromAddress });
                this.frontier = info.frontier;
                this.balance = NanocurrencyWeb.tools.convert(info.balance, 'RAW', 'NANO');
                if(info.representative) this.rep = info.representative;
            } catch(e) {
                if(this.balance === "0") throw new Error("Zero Balance");
            }

            if(this.balance === "0") throw new Error("Zero Balance");

            let work = null;
            try { work = await generateWork(this.frontier); }
            catch(e) { throw new Error("PoW failed: " + e.message); }

            const amountRaw = nanoToRawString(amountNano);
            
            const blockData = {
                walletBalanceRaw: nanoToRawString(this.balance),
                fromAddress: fromAddress,
                toAddress: toAddress,
                representativeAddress: this.rep || fromAddress,
                amountRaw: amountRaw,
                frontier: this.frontier,
                work: work
            };

            const signedBlock = NanocurrencyWeb.block.send(blockData, this.wallet.accounts[0].privateKey);
            const processRes = await rpc('process', { json_block: "true", subtype: "send", block: signedBlock });
            
            if(processRes.hash) { 
                this.frontier = processRes.hash; 
                this.balance = (Number(this.balance) - Number(amountNano)).toString();
                this.updateUI();
                return processRes.hash; 
            } else { 
                throw new Error(`Network rejected: ${processRes.error || "Unknown"}`); 
            }
        } catch(e) {
            if(retryCount < 3) {
                log(`<span style="color:orange">Sync Issue. Retrying... (${retryCount+1}/3)</span>`);
                await new Promise(r => setTimeout(r, 1500));
                try {
                    const res = await rpc('receivable', { account: this.getAddress(), count: 5, source: true });
                    for (const block of parsePendingBlocks(res)) await this.receiveBlock(block.hash, block.amount);
                } catch(rx) {}
                return this.signAndPublish(toAddress, amountNano, retryCount + 1);
            }
            throw e; 
        } finally {
            if (retryCount === 0) this.setBusy(false);
        }
    }
}

/* =========================================
   ENCODING / DECODING
   ========================================= */

const CHAR_MAP = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789;:,.'\"()[]{}+-*/= \n";
const TERMINATOR = '99';
const MAX_CHARS_PER_TX = 14;

function charToCode(c) {
    const idx = CHAR_MAP.indexOf(c);
    return idx >= 0 ? (idx + 1).toString().padStart(2, '0') : '00';
}

function codeToChar(code) {
    const idx = parseInt(code, 10) - 1;
    return (idx >= 0 && idx < CHAR_MAP.length) ? CHAR_MAP[idx] : '';
}

function tryDecodeNanoToText(nanoAmount) {
    try {
        const str = nanoAmount.toString();
        const dotIndex = str.indexOf('.');
        if (dotIndex === -1) return null;
        
        let decimals = str.substring(dotIndex + 1);
        const termPos = decimals.indexOf(TERMINATOR);
        let payload = (termPos === -1) ? decimals : decimals.substring(0, termPos);
        if (payload.length % 2 !== 0) payload += '0';
        
        let result = "";
        for (let i = 0; i < payload.length; i += 2) {
            const code = payload.substr(i, 2);
            if (code === '00') continue;
            result += codeToChar(code);
        }
        return result;
    } catch (e) { return null; }
}

function tryDecodeRawToText(rawAmount) {
    try {
        const nanoAmount = rawToNanoString(rawAmount.toString());
        const decoded = tryDecodeNanoToText(nanoAmount);
        if (decoded && decoded.length > 0) return decoded;
        
        // Fallback: hex decoding
        let hex = BigInt(rawAmount).toString(16);
        if (hex.length % 2 !== 0) hex = "0" + hex;
        let str = "";
        for (let i = 0; i < hex.length; i += 2) {
            let code = parseInt(hex.substr(i, 2), 16);
            if (code > 31 && code < 127) str += String.fromCharCode(code);
        }
        return str;
    } catch (e) { return null; }
}

function textToNano(text) {
    if (text.length <= MAX_CHARS_PER_TX) return [encodeChunk(text, false)];
    const results = [];
    for (let i = 0; i < text.length; i += MAX_CHARS_PER_TX) {
        const chunk = text.substring(i, i + MAX_CHARS_PER_TX);
        results.push(encodeChunk(chunk, i + MAX_CHARS_PER_TX < text.length));
    }
    return results;
}

function encodeChunk(text, hasMore) {
    let decimals = '';
    for (const c of text) decimals += charToCode(c);
    if (!hasMore) decimals += TERMINATOR;
    return "0." + decimals;
}

// --- BROADCASTER ---
async function broadcastMessage(payloadStr) {
    if (myWallet.isBusy) {
        log("Wallet busy, waiting...");
        await new Promise(r => setTimeout(r, 1000));
        if (myWallet.isBusy) return false;
    }
    
    const nanoAmounts = textToNano(payloadStr);
    log(`Sending ${nanoAmounts.length} TX(s)...`);
    
    const selfAddr = myWallet.getAddress();
    if (!selfAddr) { log("<span style='color:red'>No wallet</span>"); return false; }
    
    for (let i = 0; i < nanoAmounts.length; i++) {
        try {
            const hash = await myWallet.signAndPublish(selfAddr, nanoAmounts[i]);
            if (hash) {
                log(`TX ${i+1}/${nanoAmounts.length}: ${hash.slice(0,8)}...`);
            } else {
                throw new Error("TX failed");
            }
        } catch(e) {
            log(`<span style='color:red'>TX ${i+1} failed: ${e.message}</span>`);
            return false;
        }
    }
    
    await myWallet.checkReceivable();
    return true;
}

/* =========================================
   IMAGE ENCODING (GZIP + Base99)
   ========================================= */

// GZIP compression using browser APIs
async function gzipCompress(bytes) {
    if (!('CompressionStream' in window)) return bytes;
    try {
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) { return bytes; }
}

async function gzipDecompress(bytes) {
    if (!('DecompressionStream' in window)) return bytes;
    try {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) { return bytes; }
}

// Base99 encoding: ~12 bytes per TX (vs ~7 bytes with hex)
// Format: Header "NV3" + 4-byte length + GZIP data → Base99 digits → 15 pairs per TX
async function bytesToNanoAmounts(rawBytes) {
    const compressed = await gzipCompress(rawBytes);
    
    // Header: NV3 (3 bytes) + original length (4 bytes big-endian)
    const header = new Uint8Array(7);
    header.set([78, 86, 51], 0); // "NV3"
    new DataView(header.buffer).setUint32(3, rawBytes.length, false);
    
    // Combine header + compressed data
    const payload = new Uint8Array(header.length + compressed.length);
    payload.set(header, 0);
    payload.set(compressed, 7);
    
    // Convert bytes to BigInt
    let value = 0n;
    for (const b of payload) value = (value << 8n) | BigInt(b);
    
    // Convert to Base99 digits (0-98, 99 reserved for padding)
    const digits = [];
    if (value === 0n) digits.push(0);
    while (value > 0n) {
        digits.push(Number(value % 99n));
        value /= 99n;
    }
    digits.reverse();
    
    // Pack into TX amounts: 15 pairs (30 decimals) per TX
    const amounts = [];
    for (let i = 0; i < digits.length; i += 15) {
        const chunk = digits.slice(i, i + 15);
        while (chunk.length < 15) chunk.push(99); // Padding
        amounts.push('0.' + chunk.map(d => d.toString().padStart(2, '0')).join(''));
    }
    return amounts;
}

async function nanoAmountsToBytes(amountStrings) {
    // Extract Base99 digits from amounts
    const digits = [];
    for (const str of amountStrings) {
        const parts = str.split('.');
        const decimals = (parts[1] || '').replace(/[^0-9]/g, '').slice(0, 30);
        for (let i = 0; i < decimals.length; i += 2) {
            const pair = parseInt(decimals.substr(i, 2), 10);
            if (pair !== 99 && decimals.substr(i, 2).length === 2) digits.push(pair);
        }
    }
    
    // Convert Base99 to BigInt
    let value = 0n;
    for (const d of digits) value = value * 99n + BigInt(d);
    
    // Convert to bytes
    const byteArr = [];
    while (value > 0n) {
        byteArr.push(Number(value & 0xFFn));
        value >>= 8n;
    }
    byteArr.reverse();
    const bytes = new Uint8Array(byteArr);
    
    // Check header
    if (bytes.length < 7) throw new Error('Data too short');
    const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2]);
    if (magic !== 'NV3') throw new Error(`Invalid header: expected NV3, got ${magic}`);
    
    const originalLen = new DataView(bytes.buffer).getUint32(3, false);
    const compressed = bytes.slice(7);
    
    // Decompress
    const decompressed = await gzipDecompress(compressed);
    if (decompressed.length !== originalLen) {
        console.warn(`Length mismatch: expected ${originalLen}, got ${decompressed.length}`);
    }
    return decompressed;
}

let imageAmountsCache = [];
let imageBroadcastAbort = false;
let imageBroadcastProgress = { amounts: [], index: 0, active: false };

async function encodeImageToNano() {
    const fileInput = document.getElementById('imageFileInput');
    const out = document.getElementById('imageAmountsOutput');
    const err = document.getElementById('imageError');
    const stats = document.getElementById('imageStats');

    if (!fileInput?.files[0]) { if (stats) stats.style.display = 'none'; return; }
    const file = fileInput.files[0];
    
    // GZIP + Base99 is efficient, allow larger files
    if (file.size > 150 * 1024) {
        err.textContent = "File too large (>150KB).";
        if (stats) stats.style.display = 'none';
        return;
    }

    try {
        err.textContent = "Compressing & encoding...";
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        const amounts = await bytesToNanoAmounts(rawBytes);
        imageAmountsCache = amounts;
        out.value = amounts.join('\n');
        
        const totalTx = amounts.length;
        const totalSeconds = totalTx * 0.5;
        const timeString = totalSeconds < 60 
            ? Math.ceil(totalSeconds) + " sec"
            : `${Math.floor(totalSeconds / 60)}m ${Math.ceil(totalSeconds % 60)}s`;
        const sizeKB = (rawBytes.length / 1024).toFixed(1);
        const ratio = ((amounts.length * 12) / rawBytes.length * 100).toFixed(0);

        if (stats) {
            stats.style.display = 'flex';
            stats.innerHTML = `
                <div><span style="color:#888;">Size:</span> <strong>${sizeKB} KB</strong></div>
                <div><span style="color:#888;">TXs:</span> <strong>${totalTx}</strong></div>
                <div><span style="color:#888;">Est:</span> <strong>${timeString}</strong></div>
            `;
        }
        err.textContent = "";
        log(`Image encoded: ${sizeKB}KB → ${totalTx} TXs (GZIP+Base99)`);
    } catch (e) {
        err.textContent = e.message;
        if (stats) stats.style.display = 'none';
    }
}

async function broadcastImage(resumeFromIndex) {
    const out = document.getElementById('imageAmountsOutput');
    const err = document.getElementById('imageError');
    const stats = document.getElementById('imageStats');
    const btn = document.getElementById('btnBroadcastImage');
    const stopBtn = document.getElementById('btnStopImageBroadcast');
    const resumeBtn = document.getElementById('btnResumeImageBroadcast');
    
    // Handle click event being passed as argument
    let startIndex = (typeof resumeFromIndex === 'number') ? resumeFromIndex : 0;
    
    // Get amounts from cache, progress, or textarea
    let amounts;
    
    if (imageBroadcastProgress.active && imageBroadcastProgress.amounts.length > 0) {
        amounts = imageBroadcastProgress.amounts;
        startIndex = imageBroadcastProgress.index;
        log(`<span style="color:var(--neon-cyan)">Resuming from TX ${startIndex + 1}/${amounts.length}</span>`);
    } else {
        amounts = imageAmountsCache.length > 0 
            ? imageAmountsCache 
            : out.value.split('\n').filter(l => l.trim());
    }
    
    if (amounts.length === 0) {
        err.textContent = "No image encoded. Select a file first.";
        return;
    }
    
    if (!myWallet.wallet) {
        err.textContent = "Open wallet first.";
        log("<span style='color:orange'>Open wallet first</span>");
        return;
    }
    
    const selfAddr = myWallet.getAddress();
    if (!selfAddr) { err.textContent = "Wallet error."; return; }
    
    // Save progress state
    imageBroadcastProgress = { amounts, index: startIndex, active: true };
    
    // Setup UI
    imageBroadcastAbort = false;
    btn.disabled = true;
    btn.textContent = "BROADCASTING...";
    stopBtn.style.display = 'inline-block';
    if (resumeBtn) resumeBtn.style.display = 'none';
    
    const startTime = Date.now();
    const TX_DELAY = 500;
    let successCount = startIndex; // Start from where we left off
    let lastSuccessIndex = startIndex;
    
    if (startIndex === 0) {
        log(`<span style="color:var(--neon-cyan)">Starting image broadcast: ${amounts.length} TXs</span>`);
    }
    
    for (let i = startIndex; i < amounts.length; i++) {
        if (imageBroadcastAbort) {
            imageBroadcastProgress.index = i;
            log("<span style='color:orange'>Broadcast paused - use RESUME to continue</span>");
            break;
        }
        
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        err.textContent = `TX ${i+1}/${amounts.length} (${elapsed}s elapsed)`;
        
        let retries = 0;
        const maxRetries = 3;
        let txSuccess = false;
        
        while (retries < maxRetries && !txSuccess) {
            try {
                const hash = await myWallet.signAndPublish(selfAddr, amounts[i]);
                if (hash) {
                    log(`TX ${i+1}/${amounts.length}: ${hash.slice(0,8)}...`);
                    successCount++;
                    lastSuccessIndex = i + 1;
                    imageBroadcastProgress.index = lastSuccessIndex;
                    txSuccess = true;
                } else {
                    throw new Error("No hash returned");
                }
            } catch (e) {
                const errMsg = e.message.toLowerCase();
                const isBalanceError = errMsg.includes('balance') || errMsg.includes('unavailable') || 
                                       errMsg.includes('unreceivable') || errMsg.includes('insufficient') ||
                                       errMsg.includes('invalid') || errMsg.includes('sync');
                
                if (isBalanceError) {
                    log(`<span style='color:orange'>Sync Issue. Retrying... (${retries+1}/${maxRetries})</span>`);
                    await myWallet.checkReceivable(true);
                    await new Promise(r => setTimeout(r, 1500));
                    retries++;
                } else {
                    log(`<span style='color:red'>TX ${i+1} failed: ${e.message}</span>`);
                    retries = maxRetries;
                }
            }
        }
        
        if (!txSuccess) {
            imageBroadcastProgress.index = i; // Save where we failed
            log(`<span style='color:red'>Failed at TX ${i+1}. Add funds and click RESUME.</span>`);
            break;
        }
        
        // Stagger delay
        if (i < amounts.length - 1 && !imageBroadcastAbort) {
            await new Promise(r => setTimeout(r, TX_DELAY));
        }
    }
    
    // Final stats
    const totalTime = ((Date.now() - startTime) / 1000).toFixed(1);
    const isComplete = lastSuccessIndex >= amounts.length;
    const status = imageBroadcastAbort ? 'PAUSED' : (isComplete ? 'COMPLETE' : 'PARTIAL');
    
    if (stats) {
        stats.innerHTML = `
            <div><span style="color:#888;">Status:</span> <strong style="color:${isComplete ? 'var(--neon-green)' : 'orange'}">${status}</strong></div>
            <div><span style="color:#888;">Sent:</span> <strong>${lastSuccessIndex}/${amounts.length}</strong></div>
            <div><span style="color:#888;">Time:</span> <strong>${totalTime}s</strong></div>
        `;
    }
    
    log(`<span style="color:${isComplete ? 'var(--neon-green)' : 'orange'}">Broadcast ${status}: ${lastSuccessIndex}/${amounts.length} TXs in ${totalTime}s</span>`);
    
    // Receive any incoming
    await myWallet.checkReceivable();
    
    // Reset UI
    btn.disabled = false;
    btn.textContent = "BROADCAST";
    stopBtn.style.display = 'none';
    
    // Show resume button if incomplete
    if (!isComplete && resumeBtn) {
        resumeBtn.style.display = 'inline-block';
        resumeBtn.textContent = `RESUME (${amounts.length - lastSuccessIndex} left)`;
    } else {
        imageBroadcastProgress = { amounts: [], index: 0, active: false };
        if (resumeBtn) resumeBtn.style.display = 'none';
    }
}

async function resumeImageBroadcast() {
    if (imageBroadcastProgress.active && imageBroadcastProgress.amounts.length > 0) {
        log("<span style='color:var(--neon-cyan)'>Force receiving before resume...</span>");
        await myWallet.checkReceivable(true);
        await new Promise(r => setTimeout(r, 500));
        await broadcastImage(imageBroadcastProgress.index);
    } else {
        log("<span style='color:orange'>Nothing to resume</span>");
    }
}

function stopImageBroadcast() {
    imageBroadcastAbort = true;
    log("<span style='color:orange'>Stopping broadcast...</span>");
}

async function decodeImageFromNano() {
    const inp = document.getElementById('imageAmountsInput');
    const img = document.getElementById('decodedImage');
    const err = document.getElementById('decodeImageError');
    
    if (!inp?.value) return;
    try {
        err.textContent = "Decompressing...";
        const lines = inp.value.split('\n').filter(l => l.trim());
        const bytes = await nanoAmountsToBytes(lines);
        img.src = URL.createObjectURL(new Blob([bytes]));
        img.style.display = 'block';
        err.textContent = '';
        log(`Image decoded: ${lines.length} TXs → ${(bytes.length/1024).toFixed(1)}KB (GZIP+Base99)`);
    } catch (e) {
        img.style.display = 'none';
        err.textContent = e.message;
    }
}

/* =========================================
   GLOBALS & INITIALIZATION
   ========================================= */

const myWallet = new WalletManager();

async function rpc(action, params) {
    // Try preferred RPC first, then fallback to selected node
    const urls = [PREFERRED_RPC];
    if (activeRpcUrl !== PREFERRED_RPC) urls.push(activeRpcUrl);
    
    let lastError;
    for (const url of urls) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, ...params })
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            if (data.error) throw new Error(data.error);
            return data;
        } catch (e) {
            lastError = e;
        }
    }
    throw lastError || new Error('RPC failed');
}

function log(msg) {
    const consoleDiv = document.getElementById('consoleLog');
    if (consoleDiv) {
        consoleDiv.innerHTML += `> ${msg}<br>`;
        consoleDiv.scrollTop = consoleDiv.scrollHeight;
    }
    console.log(msg);
}

function getCookie(name) {
    const value = `; ${document.cookie}`;
    const parts = value.split(`; ${name}=`);
    if (parts.length === 2) return parts.pop().split(';').shift();
}

function setSecureCookie(name, value, days) {
    let expires = "";
    if (days) {
        const date = new Date();
        date.setTime(date.getTime() + (days*24*60*60*1000));
        expires = "; expires=" + date.toUTCString();
    }
    document.cookie = name + "=" + (value || "") + expires + "; path=/; SameSite=Strict; Secure";
}

window.addEventListener('DOMContentLoaded', async () => {
    log("System Booting...");

    // Bind Broadcast
    const rawInput = document.getElementById('rawMessage');
    const previewEl = document.getElementById('broadcastPreview');
    const txCountEl = document.getElementById('broadcastTxCount');
    const broadcastBtn = document.getElementById('btnBroadcast');
    
    if (rawInput && previewEl) {
        rawInput.oninput = () => {
            const msg = rawInput.value;
            if (msg.length === 0) { previewEl.textContent = '--'; txCountEl.textContent = '0'; return; }
            const encoded = textToNano(msg);
            previewEl.textContent = encoded[0] + (encoded.length > 1 ? '...' : '');
            txCountEl.textContent = encoded.length;
        };
    }
    
    if (broadcastBtn) {
        broadcastBtn.onclick = async () => {
            const msg = rawInput.value.trim();
            if (!msg) { log("<span style='color:orange'>Enter a message first</span>"); return; }
            if (!myWallet.wallet) { log("<span style='color:orange'>Open wallet first</span>"); return; }
            
            log(`Broadcasting: "${msg}"`);
            const success = await broadcastMessage(msg);
            if (success) {
                log("<span style='color:var(--neon-green)'>✓ Broadcast complete</span>");
                rawInput.value = ''; previewEl.textContent = '--'; txCountEl.textContent = '0';
            }
        };
    }
    
    // Bind Decoder
    const decodeInput = document.getElementById('decodeInput');
    const decodeResult = document.getElementById('decodeResult');
    const decodeNano = document.getElementById('decodeNano');
    const decodeRaw = document.getElementById('decodeRaw');
    const decodeBtn = document.getElementById('btnDecode');
    
    if (decodeBtn) {
        decodeBtn.onclick = async () => {
            const input = decodeInput.value.trim().toUpperCase();
            if (!input) { decodeResult.textContent = '--'; decodeNano.textContent = '--'; decodeRaw.textContent = '--'; return; }
            
            let decoded = null, rawValue = '', nanoValue = '';
            
            if (/^[0-9A-F]{64}$/i.test(input)) {
                decodeResult.textContent = 'Fetching...'; decodeResult.style.color = '#888';
                try {
                    const blockInfo = await rpc('block_info', { hash: input, json_block: 'true' });
                    if (blockInfo.amount) {
                        rawValue = blockInfo.amount;
                        nanoValue = rawToNanoString(rawValue);
                        decoded = tryDecodeNanoToText(nanoValue);
                        log(`Fetched TX ${input.slice(0,8)}...: ${rawValue} raw`);
                    } else {
                        decodeResult.textContent = '(no amount in block)'; decodeResult.style.color = '#f55';
                        decodeNano.textContent = '--'; decodeRaw.textContent = '--'; return;
                    }
                } catch(e) {
                    decodeResult.textContent = `(fetch error: ${e.message})`; decodeResult.style.color = '#f55';
                    decodeNano.textContent = '--'; decodeRaw.textContent = '--'; return;
                }
            } else if (input.includes('.')) {
                nanoValue = input.toLowerCase();
                rawValue = nanoToRawString(nanoValue);
                decoded = tryDecodeNanoToText(nanoValue);
            } else if (/^\d+$/.test(input)) {
                rawValue = input;
                nanoValue = rawToNanoString(input);
                decoded = tryDecodeNanoToText(nanoValue);
            } else {
                decodeResult.textContent = '(invalid input)'; decodeResult.style.color = '#f55';
                decodeNano.textContent = '--'; decodeRaw.textContent = '--'; return;
            }
            
            decodeNano.textContent = nanoValue;
            decodeRaw.textContent = rawValue;
            
            if (decoded) { decodeResult.textContent = decoded; decodeResult.style.color = 'var(--neon-green)'; }
            else { decodeResult.textContent = '(no valid message)'; decodeResult.style.color = '#f55'; }
        };
        
        decodeInput.onkeyup = (e) => { if (e.key === 'Enter') decodeBtn.click(); };
    }

    // Image encoder bindings
    const imageInput = document.getElementById('imageFileInput');
    if (imageInput) imageInput.addEventListener('change', encodeImageToNano);
    
    const btnDecodeImage = document.getElementById('btnDecodeImage');
    if (btnDecodeImage) btnDecodeImage.onclick = decodeImageFromNano;
    
    const btnBroadcastImage = document.getElementById('btnBroadcastImage');
    if (btnBroadcastImage) btnBroadcastImage.onclick = broadcastImage;
    
    const btnStopImageBroadcast = document.getElementById('btnStopImageBroadcast');
    if (btnStopImageBroadcast) btnStopImageBroadcast.onclick = stopImageBroadcast;
    
    const btnResumeImageBroadcast = document.getElementById('btnResumeImageBroadcast');
    if (btnResumeImageBroadcast) btnResumeImageBroadcast.onclick = resumeImageBroadcast;
    
    const btnCopyImageAmounts = document.getElementById('btnCopyImageAmounts');
    if (btnCopyImageAmounts) btnCopyImageAmounts.onclick = () => {
        const out = document.getElementById('imageAmountsOutput');
        if (out?.value) navigator.clipboard.writeText(out.value).then(() => {
            btnCopyImageAmounts.textContent = 'COPIED!';
            setTimeout(() => btnCopyImageAmounts.textContent = 'COPY', 1500);
        });
    };

    const btnCopyLog = document.getElementById('btnCopyLog');
    if (btnCopyLog) btnCopyLog.onclick = () => {
        const consoleDiv = document.getElementById('consoleLog');
        if (consoleDiv?.innerHTML) {
            const text = consoleDiv.innerHTML.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '');
            navigator.clipboard.writeText(text).then(() => {
                btnCopyLog.textContent = 'COPIED!';
                setTimeout(() => btnCopyLog.textContent = 'COPY', 1500);
            });
        }
    };

    await initNodeSelector();
    await myWallet.init();
    
    log("Ready. Select a node or open Wallet.");
});

function copyDonation() {
    const addr = document.getElementById('donationAddr').textContent;
    navigator.clipboard.writeText(addr).then(() => {
        const notice = document.getElementById('copyNotice');
        notice.style.display = 'inline';
        setTimeout(() => { notice.style.display = 'none'; }, 2000);
    });
}
