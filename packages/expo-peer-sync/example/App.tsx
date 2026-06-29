import React, { useEffect, useState, useMemo } from 'react';
import { StyleSheet, Text, View, Button, FlatList, TouchableOpacity, ScrollView } from 'react-native';
import * as SQLite from 'expo-sqlite';
import { createPeerSync, Device } from 'expo-peer-sync';
import { SQLiteAdapter } from './src/adapters/SQLiteAdapter';
import 'react-native-get-random-values';
import { v4 as uuidv4 } from 'uuid';
import Constants from 'expo-constants';

const DEVICE_ID = Constants.sessionId || uuidv4();
const DEVICE_NAME = `Phone-${DEVICE_ID.slice(0, 4)}`;

export default function App() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [status, setStatus] = useState('Idle');
  const [db, setDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const [dataCount, setDataCount] = useState(0);

  const peer = useMemo(() => createPeerSync({
    deviceId: DEVICE_ID,
    deviceName: DEVICE_NAME,
    appId: 'com.example.peersync'
  }), []);

  const adapter = useMemo(() => db ? new SQLiteAdapter(db) : null, [db]);

  const updateDataCount = async (sqAdapter: SQLiteAdapter) => {
    const changes = await sqAdapter.getChanges(-1);
    setDataCount(changes.length);
  };

  useEffect(() => {
    async function setup() {
      const database = await SQLite.openDatabaseAsync('peersync.db');
      setDb(database);
      const sqliteAdapter = new SQLiteAdapter(database);
      await sqliteAdapter.initialize();
      await updateDataCount(sqliteAdapter);
    }
    setup();

    peer.on('deviceFound', (device: Device) => {
      setDevices(prev => {
        if (prev.find(d => d.id === device.id)) return prev;
        return [...prev, device];
      });
    });

    peer.on('deviceLost', (device: any) => {
      setDevices(prev => prev.filter(d => d.name !== device.name));
    });

    peer.on('connected', (event: any) => {
      setStatus(`Connected to ${event.name || event.deviceId}`);
    });

    peer.on('disconnected', (event: any) => {
      setStatus(`Disconnected from ${event.deviceId}`);
    });

    peer.on('syncStarted', (event: any) => setStatus(`Syncing with ${event.deviceId}...`));
    peer.on('syncFinished', async (event: any) => {
      setStatus(`Sync finished with ${event.deviceId}`);
      if (adapter) await updateDataCount(adapter);
    });
    peer.on('syncFailed', (event: any) => setStatus(`Sync failed: ${event.error}`));

    return () => {
      peer.stopHosting();
      peer.stopDiscovery();
    };
  }, [peer, adapter]);

  const startHosting = async () => {
    setStatus('Hosting...');
    await peer.startHosting(adapter || undefined);
  };

  const startDiscovery = async () => {
    setStatus('Discovering...');
    await peer.startDiscovery();
  };

  const syncWith = async (device: Device) => {
    if (!adapter) return;
    try {
      setStatus(`Connecting to ${device.name}...`);
      await peer.connect(device.id);
      await peer.sync(adapter, device.id);
    } catch (e: any) {
      setStatus(`Error: ${e.message}`);
    }
  };

  const addData = async () => {
    if (!adapter) return;
    await adapter.addLocalChange({
      changeId: uuidv4(),
      entity: 'Todo',
      entityId: uuidv4(),
      operation: 'create',
      payload: { title: `New Todo ${Date.now()}` },
      timestamp: Date.now(),
      authorId: DEVICE_ID,
    });
    await updateDataCount(adapter);
    setStatus('Added local data');
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Expo Peer Sync</Text>
      <View style={styles.infoBox}>
        <Text>Device: {DEVICE_NAME}</Text>
        <Text>Records: {dataCount}</Text>
        <Text>Status: {status}</Text>
      </View>

      <View style={styles.buttons}>
        <Button title="Start Hosting" onPress={startHosting} />
        <Button title="Start Discovery" onPress={startDiscovery} />
      </View>

      <Button title="Add Local Data" onPress={addData} />

      <Text style={styles.subtitle}>Discovered Devices:</Text>
      <FlatList
        data={devices}
        keyExtractor={(item) => item.id}
        style={styles.list}
        renderItem={({ item }) => (
          <TouchableOpacity style={styles.deviceItem} onPress={() => syncWith(item)}>
            <Text style={styles.deviceName}>{item.name}</Text>
            <Text style={styles.deviceInfo}>{item.host}:{item.port}</Text>
            <Text style={styles.syncText}>Tap to Sync</Text>
          </TouchableOpacity>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
    alignItems: 'center',
    justifyContent: 'flex-start',
    paddingTop: 60,
    paddingHorizontal: 20,
  },
  title: {
    fontSize: 28,
    fontWeight: 'bold',
    marginBottom: 20,
    color: '#333',
  },
  infoBox: {
    backgroundColor: '#fff',
    padding: 15,
    borderRadius: 10,
    width: '100%',
    marginBottom: 20,
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.2,
    shadowRadius: 1.41,
  },
  subtitle: {
    fontSize: 20,
    fontWeight: '600',
    marginTop: 20,
    marginBottom: 10,
    alignSelf: 'flex-start',
  },
  buttons: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 10,
  },
  list: {
    width: '100%',
  },
  deviceItem: {
    backgroundColor: '#fff',
    padding: 15,
    borderRadius: 8,
    marginBottom: 10,
    width: '100%',
    elevation: 1,
  },
  deviceName: {
    fontSize: 16,
    fontWeight: 'bold',
  },
  deviceInfo: {
    fontSize: 12,
    color: '#666',
  },
  syncText: {
    color: '#007AFF',
    fontSize: 14,
    fontWeight: '600',
    marginTop: 5,
  }
});
