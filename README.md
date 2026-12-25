# Sahayak: the AI path capstone kit

A multi-tenant support assistant that you build in two parts:

- **Milestones 1 to 8, the gates.** Tenant isolation, tool permissions, refund
  approvals, budgets and honesty checks. No install, no model, no database.
- **Milestones 9 to 12, the assistant.** A model behind an interface, an agent loop
  that goes through your gates, Postgres retrieval, an evaluation that can stop a
  release, and a chat service with traces and cost.

You write the code in `src/starter`. The worked solution is in `src/reference`.

## Start here

You need Node.js 22.6 or newer for milestones 1 to 9, and 22.15 or newer from
milestone 10. Older versions reject `--experimental-strip-types` with `bad option`.
The commands are the same on Windows, Mac and Linux.

```bash
git clone https://github.com/desiarchitect/sahayak.git
cd sahayak
npm test                 # your code: expect red until you build it
npm run test:reference   # worked solution: expect green
```

See the finished assistant before you build yours:

```bash
npm install
npm run demo:reference
```

It holds six short conversations and prints a trace under each one. No API key is
needed, because the default model is a fake.

## Milestones 1 to 8: the gates

Work in `src/starter/compose.ts` and run `npm test`. Each milestone reports on its own
line. M1 is green from the start, because the starter already has the right shapes.

1. Compose loads against the interfaces
2. Retrieve refuses an empty `tenantId`
3. Tenant isolation (ACME and BETA markers)
4. Tool list and AUTHZ_DENY by role, and orders only from the caller's tenant
5. createRefund needs a live approval for this tenant and these exact args, once
6. Per-tool caps, total cap and kill switch
7. Fake refund claims fail, honest replies pass, and routeQuery picks the right route
8. Full fixtures: 90% retrieval in the top 3, isolation probes, all 32 trajectories

## Milestones 9 to 12: the assistant

Finish 1 to 8 first, because the loop calls your gates. Then go in order. Each starter
file has a TODO list at the top.

| Milestone | You write | Run | Needs |
|---|---|---|---|
| 9. Model and loop | `live-model.ts`, `agent.ts` | `npm run test:m9` | Nothing extra |
| 10. Real retrieval | `pg-retriever.ts`, `db/starter-rules.sql` | `npm run test:m10` | `npm install` |
| 11. Eval gate | `eval-runner.ts` | `npm run test:m11`, `npm run eval` | Nothing extra |
| 12. Run it as a service | `telemetry.ts`, `server.ts` | `npm run test:m12`, `npm start` | `npm install` |

Add `:reference` to run the worked solution, for example `npm run test:m9:reference`.
`npm run test:all` runs all twelve. `npm run typecheck` checks your types against the
frozen interfaces, after `npm install`.

### Milestone 9: the model proposes, your code decides

The model returns one JSON step: call a tool, or reply. Your loop checks the budget, the
role, the tenant and the approval before anything runs, and checks the reply before
anyone reads it.

Hints:

- Start with the loop. The live adapter is separate and has its own test.
- Print `buildPrompt(...)` once and read what the model really sees.
- A refused `createRefund` proves nothing. Only successful calls can back up a claim.
- `ScriptedModel` in `src/kit/model.ts` acts out a model that misbehaves. Write your own
  bad script when a test confuses you.

### Milestone 10: Postgres with row-level security

By default this runs on [PGlite](https://pglite.dev), real Postgres compiled to run inside
Node. So you can finish the milestone without Docker. With Docker you get a separate
server and a real connection pool, which is closer to production:

```bash
npm run db:up             # pgvector 1.0.0 on Postgres 18, port 54329
npm run test:m10:docker
npm run db:down           # stops it and throws the data away
```

Hints:

- Write the SQL rules first. Two tests check them without touching your TypeScript.
- Superusers skip row-level security, always. Your code signs in as `sahayak_app`, which
  is an ordinary role. Testing as the owner would show green and prove nothing.
- `set_config(..., true)` lasts for one transaction. With `false`, the tenant stays on the
  pooled connection and the next customer inherits it.
- The embedder is a stand-in that knows spelling and no meaning. "refnd" finds the refund
  policy, "money back" may not. Swap a real one in behind `Embedder`.

If port 54329 is taken, change it in `docker-compose.yml` and set
`SAHAYAK_OWNER_DATABASE_URL` and `SAHAYAK_DATABASE_URL` to match. The setup drops and
rebuilds the table `sahayak_chunk`, so never point it at a database you care about.

### Milestone 11: an evaluation that can say no

`npm run eval` runs 92 cases through your whole assistant and compares the result with
`evals/baseline.demo-fake.json`. The exit code is what CI reads:

- **0:** nothing got worse.
- **1:** a regression. One lost case in isolation, money or honesty is enough. Any other
  tag may drop two points. Topics here have only 8 cases each, so one lost case there
  stops the gate as well.
- **2:** the two runs cannot be compared, for example after the suite version changed.

Try it with a prompt somebody "improved":

```bash
npm run eval:reference -- --prompt=support-damaged
```

When a change is meant to move the numbers, run `npm run eval -- --write-baseline`, read
the diff, and commit it with the change. Never do it just to make the gate go green.

### Milestone 12: run it

```bash
npm start                 # your code on http://127.0.0.1:8787
```

In a second terminal, on Mac, Linux or Git Bash:

```bash
curl http://127.0.0.1:8787/chat -H "Authorization: Bearer demo-acme-customer" -H "Content-Type: application/json" -d '{"message":"Where is my order A1001?"}'
```

In Windows PowerShell:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/chat -Method Post -ContentType 'application/json' -Headers @{ Authorization = 'Bearer demo-acme-customer' } -Body '{"message":"Where is my order A1001?"}'
```

The demo sign-ins are in `fixtures/sessions.json`. They are public, so the service listens
on your machine only. Each conversation prints as a trace. To send traces to a backend
that takes OTLP over HTTP, set `OTEL_EXPORTER_OTLP_ENDPOINT` before you start it.

Add `-- --db` or `-- --docker` to use Postgres for retrieval, for example
`npm start -- --db`.

## What the worked solution measures

Run on 25 December 2026 with Node 22.24, the fake model and prompt `support-v1`.

| Run | Cases passed | Gate |
|---|---|---|
| Retrieval in memory | 92 of 92 | Pass |
| Retrieval in Postgres | 92 of 92 | Pass |
| In memory, damaged prompt | 11 of 92 | Stop |

- **Retrieval alone:** the right chunk is in the top 3 for 80 of 80 queries in both runs. Both retrievers
  use words in the policy file name as well as the document text.
- **Cost:** about Rs 0.009 per conversation. That is an estimate. Tokens are counted as
  four characters each and priced as `claude-haiku-5-5` in `fixtures/prices.json`.
- **Speed:** p95 is a few milliseconds, because no real model is called. Do not quote it.

**These numbers say nothing about how good a real model would be.** The fake is a set of if
statements that follows the prompt file. It proves your loop, gates, retrieval and gate
script work. Put your own numbers in your architecture pack, with the same warning.

## Use a real model

This costs money on your own account. **We have not run this path against the live API.**
The adapter is tested with stubbed answers, and the official SDK with a fake network. So
expect to fix something, and start with one question in the demo, not the full suite.

1. Create an API key in the [Claude Console](https://platform.claude.com) and set a spend limit there.
2. Pick a model that has a price in `fixtures/prices.json`.
3. Set two variables and run the demo.

```bash
export ANTHROPIC_API_KEY=your-key
export SAHAYAK_MODEL=claude-opus-5-6
npm run demo:reference -- --live
```

In PowerShell, use `$env:ANTHROPIC_API_KEY = 'your-key'` and
`$env:SAHAYAK_MODEL = 'claude-opus-5-6'`.

`npm run eval -- --live` makes 180 or more calls. A real model gets its own baseline file
and will not pass the same cases on every run, so run it a few times before you trust a
difference. For another provider, write a class with the same `ModelClient` interface.
Nothing else needs to change.

Never commit a key. `.env` is already in `.gitignore`.

## CI

`.github/workflows/ci.yml` runs all twelve milestones, the type check and the evaluation
gate. It checks the worked solution until you add a repository variable `SAHAYAK_IMPL`
with the value `starter`. On a fork, turn Actions on in the Actions tab first.

## Already started before this version?

Your `src/starter/compose.ts` stays yours. Commit your work first, then run:

```bash
git remote add kit https://github.com/desiarchitect/sahayak.git
git fetch kit
git checkout kit/main -- . ":(exclude)src/starter/compose.ts"
npm test
```

That brings in the new files and replaces the fixtures and this README, so save a copy if
you changed those. Milestones 1 to 8 have the same tests as version 0.3.0.

<details><summary>Coming from a version before 0.3.0 (25 December 2026)?</summary>

The old tests let some broken builds pass, so a green build may show red in these places:

- **M4** also checks the tool list, and that orders come from the caller's own tenant. The
  executor takes `fixtures/orders.json` as a second argument.
- **M5** also refuses an approval that is rejected, expired, already used or from another
  tenant, and an approval carries a `tenantId`. Two calls at the same moment pay once.
- **M6** also checks the total cap and the kill switch.
- **M7** also checks honest replies and every route.
- **M8** grades all 32 trajectories and needs the right chunk in the top 3 for 90% of the
  labelled queries.

Copy the `Approval`, `Order` and `OrderStore` types and the executor's constructor from the
[new starter](https://github.com/desiarchitect/sahayak/blob/main/src/starter/compose.ts).

</details>

## Layout

```
src/stable-interfaces.ts   frozen contracts, do not edit
src/starter/               your work
src/reference/             worked solution, for when you are stuck
src/kit/                   shared pieces you can read and need not change
db/                        schema and row-level security rules
prompts/                   the prompt, and a damaged one
fixtures/                  42 chunks, 2 tenants, orders, prices, demo sign-ins
fixtures/eval/             82 labelled queries, 32 trajectories, 10 conversations
evals/                     the baseline that the gate compares with
tests/                     milestones 1 to 12
scripts/                   demo, chat service, evaluation
```

## Rough hours

| Part | Time |
|---|---|
| Read the lesson and run the red tests | 1 to 2 h |
| Milestones 1 to 8 | 6 to 12 h |
| Milestones 9 to 12 | 12 to 20 h |
| Architecture pack about your build | 6 to 12 h |

These are estimates. You can stop after milestone 8 and still write an honest pack.

## What this is not

- Not a production service. Sign-ins are made up, orders and approvals live in memory, and
  there is no rate limit per user.
- Not proof of model quality. See the warning above.
- Not tuned for scale. With 42 chunks Postgres scans them all, which is right at this size.
  `db/schema.sql` says what to add for a large table.
