# Sahayak (helper)

Hands-on capstone for the AI Systems path. Multi-tenant support assistant:
retrieve tenant-scoped docs, call tools under ToolExecutor, gate money paths,
eval with hard checks + trajectory scoring.

## Milestones (tests in tests/milestones.test.ts)

1. Interfaces compile against stable-interfaces shapes
2. Tenant-filtered retrieve refuses empty tenantId
3. Hybrid-ish fusion returns ids only for active tenant
4. ToolExecutor denies out-of-scope tool
5. HITL payload hash mismatch blocks execute
6. Agent limits stop getOrder storms
7. scoreTrajectory hard-fails fake side effects

## Run

```bash
cd plan/sahayak
npm test
```

Reference language: TypeScript (path policy). Ports to Java/.NET/Python use the same contracts.
