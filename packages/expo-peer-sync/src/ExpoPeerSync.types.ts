export type Change<T = any> = {
  changeId: string;
  entity: string;
  entityId: string;
  operation: 'create' | 'update' | 'delete';
  payload: T;
  timestamp: number;
  authorId: string;
  version: number;
};

export interface SyncAdapter {
  getChanges(lastVersion: number): Promise<Change[]>;
  applyChanges(changes: Change[]): Promise<void>;
  getVersion(): Promise<number>;
  setVersion(version: number): Promise<void>;
}

export type Device = {
  id: string;
  name: string;
  host: string;
  port: number;
  attributes: Record<string, string>;
};

export type SyncMessage =
  | { type: 'HELLO'; deviceId: string; deviceName: string }
  | { type: 'HELLO_ACK'; deviceId: string }
  | { type: 'REQUEST_METADATA' }
  | { type: 'DATABASE_VERSION'; version: number }
  | { type: 'REQUEST_CHANGES'; sinceVersion: number }
  | { type: 'SEND_CHANGES'; changes: Change[] }
  | { type: 'ACK' }
  | { type: 'DONE' }
  | { type: 'ERROR'; message: string };
