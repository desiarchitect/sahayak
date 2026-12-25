/** Milestone 12, part 1 (reference): the loop's observer, backed by OpenTelemetry. */
import { SpanStatusCode } from '@opentelemetry/api';
import type { Tracer } from '@opentelemetry/api';
import type { Observer } from '../kit/observer.ts';

export function otelObserver(tracer: Tracer): Observer {
  return {
    span: (name, attributes, work) =>
      // startActiveSpan makes this span the parent of whatever runs inside it.
      tracer.startActiveSpan(name, { attributes }, async (span) => {
        try {
          return await work((more) => void span.setAttributes(more));
        } catch (e) {
          // The type only. Messages can hold customer data or connection strings.
          const type = e instanceof Error ? e.constructor.name : 'unknown';
          span.setAttribute('error.type', type);
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw e;
        } finally {
          span.end(); // a span that never ends is never exported
        }
      }),
  };
}
