/**
 * Milestone 12, part 1: connect the loop's observer to OpenTelemetry.
 *
 * TODO: use tracer.startActiveSpan, so spans nest. Set the attributes, run the
 * work, return its result, and end the span every time, on errors too. On an error
 * set the status to ERROR and `error.type` to the class name, then throw it again.
 * Leave the error message out, because it can hold customer data.
 */
import type { Tracer } from '@opentelemetry/api';
import type { Observer } from '../kit/observer.ts';

export function otelObserver(_tracer: Tracer): Observer {
  return { span: (_name, _attributes, work) => work(() => {}) };
}
