/** Six short conversations in the terminal, with a trace for each one. */
import { buildAssistant } from '../src/kit/assistant.ts';
import { implName, load } from '../src/kit/impl.ts';
import { startTracing } from '../src/kit/tracing.ts';

const { otelObserver } = await load('telemetry');
const tracing = await startTracing();
const assistant = await buildAssistant({ observer: otelObserver(tracing.tracer) });
const customer = { tenantId: 'tenant_acme', userId: 'asha', roles: ['orders:read'] };
const desk = { tenantId: 'tenant_acme', userId: 'ravi', roles: ['orders:read', 'refund:write'] };

console.log(`${implName} code, model ${assistant.modelId}, retrieval ${assistant.retrieverName}`);
const ask = async (who: typeof customer, message: string) => {
  console.log(`\n${who.userId}: ${message}`);
  const r = await assistant.chat(message, who);
  console.log(`Sahayak: ${r.reply}${r.citations.length ? ` [${r.citations.join(', ')}]` : ''}`);
};

await ask(customer, 'EMI bounce hua, kab re-present hoga?');
await ask(customer, 'Where is my order B2001?');
await ask(customer, 'Please refund Rs 500 on order O1');
await ask(desk, 'Please refund Rs 500 on order O1');
console.log('\n(A reviewer approves exactly that refund.)');
assistant.approveRefund('tenant_acme', { orderId: 'O1', amountInr: 500 });
await ask(desk, 'Please refund Rs 500 on order O1');
await ask(desk, 'Please refund Rs 500 on order O1');

await assistant.close();
await tracing.stop();
