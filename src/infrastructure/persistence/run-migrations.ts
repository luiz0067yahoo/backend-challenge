import { MikroORM } from '@mikro-orm/postgresql';
import { buildMikroOrmConfig } from './mikro-orm.config';

async function run() {
  const direction = process.argv[2] ?? 'up';
  const orm = await MikroORM.init(buildMikroOrmConfig());
  try {
    const migrator = orm.getMigrator();
    if (direction === 'down') {
      await migrator.down();
      console.log('Migrations rolled back.');
    } else {
      await migrator.up();
      console.log('Migrations applied.');
    }
  } finally {
    await orm.close(true);
  }
}

run().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
