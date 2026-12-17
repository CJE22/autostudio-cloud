// E2E only: seeds a throwaway data folder (AUTOSTUDIO_DATA_DIR) with clearly-labelled test rows.
import { openDb } from "@/lib/db";
import { migrate } from "@/lib/db/migrate";
const d = await openDb({ embeddedDir: process.env.AUTOSTUDIO_DATA_DIR + "/pglite" });
await migrate(d);
await d.query(`INSERT INTO dealerships (name, domain, city, state, stage, score, recommendation) VALUES
  ('E2E Test Motors', 'e2e-test-motors.example', 'Testville', 'NC', 'qualified', 82, '{"reasons":["test row: phone photos on a cluttered lot"]}'),
  ('E2E Sample Auto', 'e2e-sample-auto.example', 'Sampleton', 'SC', 'qualified', 64, '{"reasons":["test row"]}')`);
await d.query("INSERT INTO tasks (title) VALUES ('E2E test task')");
await d.close();
console.log("seeded");
