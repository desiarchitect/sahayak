/**
 * Starts OpenTelemetry. By default each finished conversation prints as a small
 * tree. Set OTEL_EXPORTER_OTLP_ENDPOINT to send traces to any OTLP backend.
 */
import { context } from '@opentelemetry/api';
import type { Tracer } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { BatchSpanProcessor, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';

export async function startTracing(
  exporter?: SpanExporter
): Promise<{ tracer: Tracer; stop: () => Promise<void> }> {
  process.env.OTEL_SERVICE_NAME ??= 'sahayak';
  // Without this, spans that cross an await lose their parent.
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  let processor;
  if (exporter) {
    processor = new SimpleSpanProcessor({ exporter });
  } else if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
    const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-http');
    processor = new BatchSpanProcessor({ exporter: new OTLPTraceExporter() });
  } else {
    processor = new SimpleSpanProcessor({ exporter: new TreeExporter() });
  }
  const provider = new TracerProvider({ spanProcessors: [processor] });
  return { tracer: provider.getTracer('sahayak'), stop: () => provider.shutdown() };
}

/** Prints a trace once its root span ends. Children always end before the root. */
class TreeExporter implements SpanExporter {
  private waiting = new Map<string, ReadableSpan[]>();

  export(spans: ReadableSpan[], done: (result: { code: number }) => void) {
    for (const span of spans) {
      const { traceId } = span.spanContext();
      const trace = [...(this.waiting.get(traceId) ?? []), span];
      this.waiting.set(traceId, trace);
      if (!span.parentSpanContext) {
        this.waiting.delete(traceId);
        this.print(span, trace, '');
      }
    }
    done({ code: 0 });
  }

  private print(span: ReadableSpan, trace: ReadableSpan[], indent: string) {
    const ms = span.duration[0] * 1000 + span.duration[1] / 1e6;
    const a = span.attributes;
    const notes = [
      a['gen_ai.usage.input_tokens'] !== undefined &&
        `${a['gen_ai.usage.input_tokens']} in, ${a['gen_ai.usage.output_tokens']} out`,
      a['sahayak.tool.ok'] === false && 'refused',
      a['sahayak.retrieval.chunks'] !== undefined && `${a['sahayak.retrieval.chunks']} chunks`,
      a['sahayak.stop'],
      a['sahayak.cost_inr'] !== undefined && `Rs ${Number(a['sahayak.cost_inr']).toFixed(4)}`,
    ].filter(Boolean);
    console.log(`${indent}${span.name}  ${ms.toFixed(1)} ms  ${notes.join(', ')}`);
    trace
      .filter((s) => s.parentSpanContext?.spanId === span.spanContext().spanId)
      .sort((x, y) => x.startTime[0] - y.startTime[0] || x.startTime[1] - y.startTime[1])
      .forEach((child) => this.print(child, trace, `${indent}  `));
  }

  shutdown = async () => {};
  forceFlush = async () => {};
}
