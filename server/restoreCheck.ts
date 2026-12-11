// `npm run restore-check [backup.db]`: checks that a database backup opens and is restorable (see utils/backups.ts).
// Without an argument it checks the newest backup in $DATA_DIR/backups. Exits 1 on a problem.
// In the app container (compiled JS): `docker compose exec app node dist-server/restoreCheck.js`.
import config from "./config.ts";
import { runRestoreCheck } from "./utils/backups.ts";

process.exitCode = runRestoreCheck({
  args: process.argv.slice(2),
  dataDir: String(config.DATA_DIR),
  log: (line) => console.log(line),
});
