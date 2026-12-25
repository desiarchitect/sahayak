/**
 * The loop reports what it does through this, so it needs no tracing library.
 * Milestone 12 connects it to OpenTelemetry.
 */
export type Attributes = Record<string, string | number | boolean>;

export interface Observer {
  span<T>(
    name: string,
    attributes: Attributes,
    work: (set: (more: Attributes) => void) => Promise<T>
  ): Promise<T>;
}

export const silentObserver: Observer = {
  span: (_name, _attributes, work) => work(() => {}),
};
