import { readDatabaseConfig } from '../config/env.ts';
import { connect } from './client.ts';
import { cleanupRun, migrateDatabase, seed } from './maintenance.ts';

async function main() {
  const config = readDatabaseConfig(process.env);
  const db = connect(config.databaseUrl, config.databaseCa, 1);
  try {
    switch (process.argv[2]) {
      case 'migrate':
        await migrateDatabase(db);
        console.log('Migrations applied');
        break;
      case 'seed': console.log(await seed(db)); break;
      case 'cleanup': console.log(await cleanupRun(db)); break;
      default: throw new Error('Unknown command');
    }
  } finally {
    await db.$client.end();
  }
}

main().catch(() => {
  console.error('Database command failed. Check configuration, connectivity, migrations and dataset integrity.');
  process.exitCode = 1;
});
