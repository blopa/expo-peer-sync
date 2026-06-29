import { EventEmitter, NativeModule as NativeModuleType, requireNativeModule } from 'expo-modules-core';
import { Device, SyncAdapter, SyncMessage } from './ExpoPeerSync.types';

type ExpoPeerSyncNativeModule = {
  startHosting(name: string, txtRecords: Record<string, string>): Promise<void>;
  stopHosting(): Promise<void>;
  startDiscovery(): Promise<void>;
  stopDiscovery(): Promise<void>;
  connect(host: string, port: number): Promise<string>;
  disconnect(connectionId: string): Promise<void>;
  sendMessage(connectionId: string, message: string): Promise<void>;
} & NativeModuleType;

const NativeModule = requireNativeModule<ExpoPeerSyncNativeModule>('ExpoPeerSync');
const eventEmitter = new EventEmitter<any>(NativeModule as any);

export class PeerSync {
  private deviceId: string;
  private deviceName: string;
  private appId: string;
  private version = 1;
  private discoveredDevices = new Map<string, Device>();
  private deviceToConnection = new Map<string, string>();
  private connectionToDevice = new Map<string, string>();
  private listeners: Record<string, ((...args: any[]) => void)[]> = {};
  private _currentAdapter?: SyncAdapter;

  constructor(options: { deviceId: string; deviceName: string; appId: string }) {
    this.deviceId = options.deviceId;
    this.deviceName = options.deviceName;
    this.appId = options.appId;

    eventEmitter.addListener('deviceFound', (device: any) => {
      const deviceId = device.attributes?.deviceId;
      if (deviceId && deviceId !== this.deviceId) {
        const fullDevice = { ...device, id: deviceId };
        this.discoveredDevices.set(deviceId, fullDevice);
        this.emit('deviceFound', fullDevice);
      }
    });

    eventEmitter.addListener('deviceLost', (device: any) => {
      // Find device by name if ID is not available in lost event
      for (const [id, d] of this.discoveredDevices.entries()) {
        if (d.name === device.name) {
          this.discoveredDevices.delete(id);
          this.emit('deviceLost', d);
          break;
        }
      }
    });

    eventEmitter.addListener('messageReceived', async (event: any) => {
      try {
        const msg: SyncMessage = JSON.parse(event.message);
        this.handleMessage(msg, event.connectionId);
      } catch (e) {
        console.error('Failed to parse message', e);
      }
    });

    eventEmitter.addListener('disconnected', (event: any) => {
      const deviceId = this.connectionToDevice.get(event.connectionId);
      if (deviceId) {
        this.deviceToConnection.delete(deviceId);
        this.connectionToDevice.delete(event.connectionId);
        this.emit('disconnected', { deviceId });
      }
    });
  }

  async startHosting(adapter?: SyncAdapter) {
    this._currentAdapter = adapter;
    await NativeModule.startHosting(this.deviceName, {
      deviceId: this.deviceId,
      deviceName: this.deviceName,
      appId: this.appId,
      version: String(this.version),
    });
  }

  async stopHosting() {
    await NativeModule.stopHosting();
  }

  async startDiscovery() {
    await NativeModule.startDiscovery();
  }

  async stopDiscovery() {
    await NativeModule.stopDiscovery();
  }

  async connect(deviceId: string) {
    const device = this.discoveredDevices.get(deviceId);
    if (!device) throw new Error(`Device ${deviceId} not found`);
    const connectionId = await NativeModule.connect(device.host, device.port);
    this.deviceToConnection.set(deviceId, connectionId);
    this.connectionToDevice.set(connectionId, deviceId);
    await this.sendSyncMessage(deviceId, { type: 'HELLO', deviceId: this.deviceId, deviceName: this.deviceName });
  }

  async disconnect(deviceId: string) {
    const connectionId = this.deviceToConnection.get(deviceId);
    if (connectionId) {
      await NativeModule.disconnect(connectionId);
      this.deviceToConnection.delete(deviceId);
      this.connectionToDevice.delete(connectionId);
    }
  }

  private async sendSyncMessage(deviceId: string, message: SyncMessage) {
    const connectionId = this.deviceToConnection.get(deviceId);
    if (!connectionId) throw new Error(`No connection for device ${deviceId}`);
    await NativeModule.sendMessage(connectionId, JSON.stringify(message));
  }

  private async handleMessage(msg: SyncMessage, connectionId: string) {
    let deviceId = this.connectionToDevice.get(connectionId);

    // Basic protocol state machine
    switch (msg.type) {
      case 'HELLO':
        if (msg.deviceId) {
          this.deviceToConnection.set(msg.deviceId, connectionId);
          this.connectionToDevice.set(connectionId, msg.deviceId);
          deviceId = msg.deviceId;
          this.emit('connected', { deviceId: msg.deviceId, name: msg.deviceName });
          await this.sendSyncMessage(msg.deviceId, { type: 'HELLO_ACK', deviceId: this.deviceId });
        }
        break;
      case 'HELLO_ACK':
        if (msg.deviceId) {
          this.deviceToConnection.set(msg.deviceId, connectionId);
          this.connectionToDevice.set(connectionId, msg.deviceId);
          deviceId = msg.deviceId;
          this.emit('connected', { deviceId: msg.deviceId });
        }
        break;
      case 'REQUEST_METADATA':
        if (deviceId) {
          const adapter = this._currentAdapter;
          const version = adapter ? await adapter.getVersion() : 0;
          await this.sendSyncMessage(deviceId, { type: 'DATABASE_VERSION', version });
        }
        break;
      case 'REQUEST_CHANGES':
        if (deviceId) {
          const adapter = this._currentAdapter;
          const changes = adapter ? await adapter.getChanges(msg.sinceVersion) : [];
          await this.sendSyncMessage(deviceId, { type: 'SEND_CHANGES', changes });
        }
        break;
      case 'SEND_CHANGES':
        if (deviceId) {
          const adapter = this._currentAdapter;
          if (adapter) {
            await adapter.applyChanges(msg.changes);
            await this.sendSyncMessage(deviceId, { type: 'ACK' });
          }
        }
        break;
      // Further protocol steps will be handled inside the sync() method
      default:
        this.emit('message', { msg, deviceId, connectionId });
    }
  }

  async sync(adapter: SyncAdapter, targetDeviceId?: string) {
    const devicesToSync = targetDeviceId ? [targetDeviceId] : Array.from(this.deviceToConnection.keys());

    for (const deviceId of devicesToSync) {
      try {
        this.emit('syncStarted', { deviceId });
        await this.performSyncFlow(adapter, deviceId);
        this.emit('syncFinished', { deviceId });
      } catch (error) {
        this.emit('syncFailed', { deviceId, error });
      }
    }
  }

  private async performSyncFlow(adapter: SyncAdapter, deviceId: string) {
    // 1. Request Metadata
    await this.sendSyncMessage(deviceId, { type: 'REQUEST_METADATA' });
    const remoteVersion = await this.waitForMessageType(deviceId, 'DATABASE_VERSION');

    const localVersion = await adapter.getVersion();

    // 2. Exchange Changes (simplified for v1 LWW)
    // Pull changes
    await this.sendSyncMessage(deviceId, { type: 'REQUEST_CHANGES', sinceVersion: localVersion });
    const pullMsg = await this.waitForMessageType(deviceId, 'SEND_CHANGES');
    await adapter.applyChanges(pullMsg.changes);

    // Push changes
    const localChanges = await adapter.getChanges(remoteVersion.version);
    await this.sendSyncMessage(deviceId, { type: 'SEND_CHANGES', changes: localChanges });
    await this.waitForMessageType(deviceId, 'ACK');

    // 3. Done
    await this.sendSyncMessage(deviceId, { type: 'DONE' });

    // Update local version after sync (simplified)
    const latestVersion = Math.max(localVersion, ...pullMsg.changes.map((c: any) => c.version), remoteVersion.version);
    await adapter.setVersion(latestVersion);
  }

  private waitForMessageType(deviceId: string, type: SyncMessage['type']): Promise<any> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Sync timeout')), 10000);
      const listener = (event: any) => {
        if (event.deviceId === deviceId && event.msg.type === type) {
          this.off('message', listener);
          clearTimeout(timeout);
          resolve(event.msg);
        }
      };
      this.on('message', listener);
    });
  }

  on(event: string, callback: (...args: any[]) => void) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(callback);
  }

  off(event: string, callback: (...args: any[]) => void) {
    if (!this.listeners[event]) return;
    this.listeners[event] = this.listeners[event].filter(cb => cb !== callback);
  }

  private emit(event: string, ...args: any[]) {
    this.listeners[event]?.forEach(cb => cb(...args));
  }
}

export function createPeerSync(options: { deviceId: string; deviceName: string; appId: string }) {
  return new PeerSync(options);
}
