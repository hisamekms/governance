export type Outcome<T, E = string> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };
export const success = <T>(value: T): Outcome<T, never> => ({ ok: true, value });
export const failure = <E>(error: E): Outcome<never, E> => ({ ok: false, error });

/** A rejection with a stable code, raised by application services and mapped to HTTP / MCP errors at the edge. */
export class GovernanceError extends Error {
  constructor(
    readonly code: 'invalid' | 'forbidden' | 'not_found' | 'conflict' | 'unauthenticated' | 'unavailable',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'GovernanceError';
  }
}
