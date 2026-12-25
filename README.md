# Sahayak (helper) — AI path capstone kit

Multi-tenant support assistant **gates** you implement against frozen interfaces.

**Requires Node.js 22.6 or newer.** The tests run TypeScript directly with
`--experimental-strip-types`, which older Node versions reject with
`bad option`. The tests need no `npm install`. Only the optional type check does.

## What changed on 25 December 2026 (0.3.0)

The old tests let some broken builds pass, so the same eight milestones now
check more. If you started before this date, a build that was green may show red
in these places:

- **M4** also checks the tool list, and that orders come from the caller's own
  tenant. The executor now takes `fixtures/orders.json` as a second argument.
- **M5** also refuses an approval that is rejected, expired, already used or from
  another tenant, and an approval now carries a `tenantId`. Two calls at the same
  moment must pay only once.
- **M6** also checks the total cap and the kill switch.
- **M7** also checks honest replies and every route.
- **M8** now grades all 32 trajectories, with more wordings and some Hinglish, and
  needs the right chunk in the top 3 for 90% of the labelled queries.

To get the new tests and keep your own code, commit your work first, then run:

```bash
git remote add kit https://github.com/desiarchitect/sahayak.git
git fetch kit
git checkout kit/main -- .gitignore README.md package.json tsconfig.json tests fixtures src/reference
npm test
```

That leaves `src/starter/compose.ts` alone, so your code stays as it is. Copy the
new `Approval`, `Order` and `OrderStore` types and the executor's constructor from
the [new starter](https://github.com/desiarchitect/sahayak/blob/main/src/starter/compose.ts),
then work through the red milestones. If you changed the fixtures yourself, save a
copy before the checkout, because it replaces them.

## Layout

```
sahayak/
  src/
    stable-interfaces.ts     # frozen contracts (do not change casually)
    starter/compose.ts       # YOUR work — tests import this by default
    reference/compose.ts     # staff solution (self-check only)
  fixtures/
    tenants.json             # 42 chunks across 2 tenants
    orders.json              # each tenant's own orders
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

Each milestone reports on its own line, so you see every red one in a single run.
M1 is green from the start, because the starter already has the right shapes.

Optional type check against the frozen interfaces:

```bash
npm install
npm run typecheck
```

## Milestones

1. Compose loads against interfaces  
2. Retrieve refuses empty `tenantId`  
3. Tenant isolation (ACME/BETA markers)  
4. Tool list and AUTHZ_DENY by role, and orders only from the caller's tenant  
5. createRefund needs a live approval for this tenant and these exact args, once  
6. Per-tool caps, total cap and kill switch  
7. Trajectory hard-fails fake refund claims, passes honest replies + routeQuery  
8. Full fixtures: 90% retrieval in the top 3, isolation probes, all 32 trajectories  

## What this is not

- Not a hosted WhatsApp bot  
- Not a live LLM (no provider keys required for milestones)  
- Not claiming production hybrid ANN until you wire pgvector  

## Optional next steps

1. Load `fixtures/policies/pgvector-schema.sql` and implement a SQL retriever.  
2. Wire `ModelClient` for one golden chat path.  
3. Write the architecture pack about **your** starter implementation.
