# Sahayak (helper) — AI path capstone kit

Multi-tenant support assistant **gates** you implement against frozen interfaces.

**Requires Node.js 22.6 or newer.** The tests run TypeScript directly with
`--experimental-strip-types`, which older Node versions reject with
`bad option`. No `npm install` needed.

## Layout

```
sahayak/
  src/
    stable-interfaces.ts     # frozen contracts (do not change casually)
    starter/compose.ts       # YOUR work — tests import this by default
    reference/compose.ts     # staff solution (self-check only)
  fixtures/
    tenants.json             # 42 chunks across 2 tenants
    eval/labelled-queries.json   # 80+ labelled queries
    eval/golden-transcripts.json # 30+ trajectories
    policies/pgvector-schema.sql # optional real store sketch
  tests/milestones.test.ts   # milestones 1–8
```

## How to learn (honest hours)

| Phase | What you do | Rough time |
|---|---|---|
| A | Read lesson `sahayak-milestones`, run failing starter tests | 1–2 h |
| B | Implement M2–M7 gates in `starter/compose.ts` until green | 6–12 h |
| C | Expand ranking / optional pgvector / more tools | 6–12 h |
| D | Architecture pack using your fork + measured fixture notes | 6–12 h |
| **Total when kit is real** | | **~20–40 h** |

`npm test` (starter) should **fail** until you implement.  
`npm run test:reference` should **pass** on an intact staff solution.

## Commands

```bash
git clone https://github.com/desiarchitect/sahayak.git
cd sahayak
npm test                 # starter (expect FAIL until you code)
npm run test:reference   # reference (expect PASS)
```

## Milestones

1. Compose loads against interfaces  
2. Retrieve refuses empty `tenantId`  
3. Tenant isolation (ACME/BETA markers)  
4. ToolExecutor AUTHZ_DENY out of role  
5. createRefund requires matching payload hash approval  
6. Per-tool budgets stop getOrder storms  
7. Trajectory hard-fails fake refund claims + routeQuery  
8. Fixture isolation probes + lie trajectories  

## What this is not

- Not a hosted WhatsApp bot  
- Not a live LLM (no provider keys required for milestones)  
- Not claiming production hybrid ANN until you wire pgvector  

## Optional next steps

1. Load `fixtures/policies/pgvector-schema.sql` and implement a SQL retriever.  
2. Wire `ModelClient` for one golden chat path.  
3. Write the architecture pack about **your** starter implementation.
