/** What the error classes record about themselves: their name, brand and default `retryable`. */
interface ErrorClassInfo {
  readonly name: string;
  readonly brand: symbol;
  readonly retryable: boolean;
}

const registry: WeakMap<object, ErrorClassInfo> = new WeakMap();

const baseBrand: symbol = Symbol.for('alsoasked.AlsoAskedError');

/** Returns whether a value carries a brand, without trusting its prototype chain. */
function hasBrand(value: unknown, symbol: symbol): boolean {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    Object.hasOwn(value, symbol)
  );
}

/**
 * The static `Symbol.hasInstance` of every error class: checks the class's brand rather than the prototype chain,
 * so `instanceof` holds across the ESM and CommonJS copies of the package. A subclass the SDK didn't brand falls
 * back to the ordinary check.
 */
function hasInstance(this: object, value: unknown): boolean {
  const info = registry.get(this);
  if (info === undefined) {
    return Function.prototype[Symbol.hasInstance].call(this, value);
  }
  return hasBrand(value, info.brand);
}

/**
 * Records an error class's brand, `Symbol.for("alsoasked.<name>")`, and gives the class its own static
 * `Symbol.hasInstance`. The name is passed as a string because bundlers may rename classes; `retryable` is the
 * default of the class's errors.
 */
function brand(
  errorClass: object,
  name: string,
  { retryable = false }: { readonly retryable?: boolean } = {},
): void {
  registry.set(errorClass, { name, brand: Symbol.for(`alsoasked.${name}`), retryable });
  Object.defineProperty(errorClass, Symbol.hasInstance, { value: hasInstance });
}

/**
 * Brands a new error: every branded class in its chain adds its brand, and the nearest one gives its name and
 * default `retryable`.
 */
function brandInstance(error: Error, errorClass: unknown): void {
  let info: ErrorClassInfo | undefined;
  let current = errorClass;
  while (typeof current === 'function') {
    const found = registry.get(current);
    if (found !== undefined) {
      Object.defineProperty(error, found.brand, { value: true });
      info ??= found;
    }
    current = Object.getPrototypeOf(current);
  }
  if (info !== undefined) {
    error.name = info.name;
  }
  // `message` is enumerable too, so a JSON form of the error keeps it; the transport `cause` stays hidden.
  Object.defineProperty(error, 'message', {
    value: error.message,
    enumerable: true,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(error, 'retryable', {
    value: info?.retryable ?? false,
    enumerable: true,
    configurable: true,
  });
}

export { baseBrand, brand, brandInstance, hasBrand };
