import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { IsoTimestamp } from '../shared/domain/types.ts';
import { createServerApp } from './app.ts';
import { createDatabase, seedDemoDataIfEmpty, seedLeaveAndReservationsIfEmpty } from './db.ts';

const port = Number(process.env.PORT ?? 3001);
const dbPath = process.env.KINMU_DB_PATH ?? join(process.cwd(), 'data', 'kinmu.sqlite');
const staticDir = join(process.cwd(), 'dist', 'client');

const db = createDatabase(dbPath);
const bootNow = new Date().toISOString() as IsoTimestamp;
seedDemoDataIfEmpty(db, bootNow);
seedLeaveAndReservationsIfEmpty(db, bootNow);

const server = createServerApp({
  db,
  staticDir: existsSync(staticDir) ? staticDir : undefined,
});

server.listen(port, () => {
  process.stdout.write(`kinmu server listening on http://localhost:${port}\n`);
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
