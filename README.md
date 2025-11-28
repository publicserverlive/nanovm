# NanoVM 

**Encode Data in NANO Transaction Amounts**

> *Use the 30 decimal places of NANO amounts as a data transport layer.*

Demo: https://publicserverlive.github.io/nanovm/

---

## 1. Information Theory

NanoVM explores using Nano as a **message and computation layer**. The core ideas:

- **Information capacity of Nano amounts**  
  Each transaction supports 30 decimal places. Treating those as base-10 symbols:
  - Total states: 10³⁰
  - Information capacity: ~99.66 bits per transaction
  - This is a high-bandwidth, feeless, globally replicated data channel.

- **Nano as a shared append-only log**  
  The blockchain stores an immutable sequence of values. Clients read this log, interpret messages according to a shared spec, and produce effects (state changes, new transactions).

- **Client-side deterministic computation**  
  All computation happens in clients, but **verifiably deterministic**: given the same transcript and VM spec, every honest client computes the same result. Nano serves as a tamper-evident log of inputs and state commitments.

- **BitVM-inspired verification**  
  Clients commit to programs, inputs, and execution traces via hashes stored in Nano decimals. Anyone can recompute and verify consistency from the transcript.

---

## 2. Features

- **Text Encoder** - Text → NANO amount (broadcasts to self)
- **Text Decoder** - TX hash / NANO amount / raw → Text
- **Image Encoder** - Images → GZIP + Base99 encoded amounts
- **Multi-TX** - Auto-splits messages >14 chars

```
Text:    "Hello"
Encoded: 0.080512121527000000000000000099
                                      └─ terminator
         └─────────────────────────────── 2-digit char codes
```

### Image Encoding (NV3 Format)

Images use GZIP compression + Base99 encoding for efficiency:
- ~12 bytes per transaction (vs ~7 with hex)
- GZIP compression reduces size 20-60%
- Header: `NV3` + 4-byte original length

### Programs as Interactive Transcripts

A NanoVM "program" is not executed inside Nano consensus. Instead:

- A **program account** publishes messages that define and update state
- Messages are **authoritative** by configuration or policy
- Later messages can **supersede** earlier ones (mutable logic, immutable log)

Clients reconstruct state by:
1. Reading all messages for `(program_id, session_id)`
2. Validating signatures and structure
3. Applying deterministic rules ("latest valid version wins")

### Client-Side Deterministic Computation

Use Nano as a global log of inputs and state commitments. Define a deterministic VM in clients. Given the same transcript, every client computes the same outputs.

**Applications:**
- Off-chain rollup-like state machines
- Deterministic oracles and data feeds
- Interactive protocols (games, auctions) with verifiable outcomes

---

## 3. Protocol: Character Map

Messages encoded in NANO decimal places. Format: `0.[PAYLOAD]99`

### Legend (2-digit codes)

| Range | Type | Characters |
|-------|------|------------|
| 00 | Empty | (skip) |
| 01-26 | A-Z | ABCDEFGHIJKLMNOPQRSTUVWXYZ |
| 27-52 | a-z | abcdefghijklmnopqrstuvwxyz |
| 53-62 | 0-9 | 0123456789 |
| 63-78 | Punct | `;:,.'\"()[]{}+-*/=` |
| 79 | Space | ` ` |
| 80 | Newline | `\n` |
| 81-98 | **Opcodes** | (see below) |
| 99 | END | Terminator |

### Opcodes (81-98) - BitVM/ZK

| Code | Op | Code | Op | Code | Op |
|------|-----|------|-----|------|-----|
| 81 | PUSH | 87 | MUL | 93 | NOT |
| 82 | POP | 88 | MOD | 94 | COMMIT |
| 83 | DUP | 89 | **NAND** | 95 | REVEAL |
| 84 | SWAP | 90 | AND | 96 | PROVE |
| 85 | ADD | 91 | OR | 97 | VERIFY |
| 86 | SUB | 92 | XOR | 98 | HALT |

### Wire Format
```
0.[PAYLOAD]99     ← complete message
0.[PAYLOAD]       ← more TXs coming (no 99)
```

### Examples
```
Text:  "Hello" → 0.080512121527000000000000000099
                  H  e  l  l  o  END

VM:    0.53548399 → PUSH 5, PUSH 3, ADD, HALT → [8]
```

---

## Status Checklist

- [x] **2-digit encoding** with 99 terminator
- [x] **Opcodes 79-98** for VM operations
- [x] **Image encoding** GZIP + Base99 (NV3 format)
- [x] **Broadcast with retry** auto-receive on balance errors
- [ ] **ZK-SNARKs** (Circom/snarkjs) for smaller proofs

---

## 4. Future Potential: "Virtual Nano"

"Virtual Nano" is a conceptual hyper-layer asset model on top of Nano:

- **Burn-as-commit**  
  Send Nano to burn addresses while publishing NanoVM messages that define corresponding "Virtual Nano" in a hyper layer. The burn + message together attest to virtual asset creation.

- **Virtual Nano ledger in clients**  
  Clients track a separate ledger of Virtual Nano balances driven by NanoVM messages:
  - Transfers between parties
  - Complex conditions and programs
  - Optional privacy features

---
## TODO
add hex entry to wallet input

---

## Further Reading & Inspiration

- **BitVM:** [github.com/BitVM/BitVM](https://github.com/BitVM/BitVM)
- **Deterministic VMs:** [github.com/AluVM/aluvm-spec](https://github.com/AluVM/aluvm-spec)
- **Virtual Nano concept:** [Dr Maxim Orlovsky: Prime - New Layer 1 for Bitcoin](https://youtu.be/vHsAJXSpfzU)
- **Nano RPC:** [rainstorm.city](https://rainstorm.city/)
- **nanocurrency-web:** [github.com/numtel/nanocurrency-web](https://github.com/numtel/nanocurrency-web)

---

**Disclaimer:** This software is experimental. Use a fresh "Burner Wallet" with small amounts when interacting with experimental dApps.

---

Thank you for reading! If you find this interesting, please consider supporting my work on Nano:

`nano_1i5kzrcodkab1rcrzu4scasd5zatkyixtcwmg49re5b95tihnkrxgd3tjah7`