import { SQLiteDatabase } from 'expo-sqlite';
import { SyncAdapter, Change } from 'expo-peer-sync';

export class SQLiteAdapter implements SyncAdapter {
  constructor(private db: SQLiteDatabase) {}

  async initialize() {
    await this.db.execAsync(`
      CREATE TABLE IF NOT EXISTS changes (
        changeId TEXT PRIMARY KEY,
        entity TEXT,
        entityId TEXT,
        operation TEXT,
        payload TEXT,
        timestamp INTEGER,
        authorId TEXT,
        version INTEGER
      );
      CREATE TABLE IF NOT EXISTS sync_metadata (
        key TEXT PRIMARY KEY,
        value TEXT
      );
    `);
  }

  async getChanges(lastVersion: number): Promise<Change[]> {
    const result = await this.db.getAllAsync<any>(
      'SELECT * FROM changes WHERE version > ? ORDER BY version ASC',
      [lastVersion]
    );
    return result.map(row => ({
      ...row,
      payload: JSON.parse(row.payload)
    }));
  }

  async applyChanges(changes: Change[]): Promise<void> {
    for (const change of changes) {
      // Check if change already exists
      const existing = await this.db.getFirstAsync<any>(
        'SELECT * FROM changes WHERE changeId = ?',
        [change.changeId]
      );
      if (existing) continue;

      // Implement Last Write Wins logic based on timestamp
      const latest = await this.db.getFirstAsync<any>(
        'SELECT timestamp FROM changes WHERE entityId = ? ORDER BY timestamp DESC LIMIT 1',
        [change.entityId]
      );

      if (!latest || change.timestamp > latest.timestamp) {
        await this.db.runAsync(
          'INSERT INTO changes (changeId, entity, entityId, operation, payload, timestamp, authorId, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [change.changeId, change.entity, change.entityId, change.operation, JSON.stringify(change.payload), change.timestamp, change.authorId, change.version]
        );
        // Here you would also update your actual data table (e.g., 'todos' or 'expenses')
      }
    }
  }

  async getVersion(): Promise<number> {
    const result = await this.db.getFirstAsync<any>(
      "SELECT value FROM sync_metadata WHERE key = 'database_version'"
    );
    return result ? parseInt(result.value) : 0;
  }

  async setVersion(version: number): Promise<void> {
    await this.db.runAsync(
      "INSERT OR REPLACE INTO sync_metadata (key, value) VALUES ('database_version', ?)",
      [version.toString()]
    );
  }

  async addLocalChange(change: Omit<Change, 'version'>) {
    const currentVersion = await this.getVersion();
    const newVersion = currentVersion + 1;
    await this.db.runAsync(
      'INSERT INTO changes (changeId, entity, entityId, operation, payload, timestamp, authorId, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [change.changeId, change.entity, change.entityId, change.operation, JSON.stringify(change.payload), change.timestamp, change.authorId, newVersion]
    );
    await this.setVersion(newVersion);
  }
}
