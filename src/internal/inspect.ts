/** What tests may read from a client without a public accessor. */
export interface ClientInfo {
  readonly baseUrl: string;
}

const registry = new WeakMap<object, ClientInfo>();

/** Records a client's resolved configuration; called by the constructor. */
export function registerClient(client: object, info: ClientInfo): void {
  registry.set(client, info);
}

/** Returns what the constructor recorded, for the conformance construction check. */
export function inspectClient(client: object): ClientInfo | undefined {
  return registry.get(client);
}
