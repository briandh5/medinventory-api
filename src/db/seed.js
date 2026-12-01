import bcrypt from 'bcryptjs';
import { pool } from './pool.js';

/** Demo data: three users (one per role), two facilities, a small catalog and a few lots. */
export async function seed() {
  const hash = (p) => bcrypt.hash(p, 10);
  const users = [
    ['admin@demo.local', 'Ana Admin', await hash('admin-demo-123'), 'admin'],
    ['pharma@demo.local', 'Pablo Pharmacist', await hash('pharma-demo-123'), 'pharmacist'],
    ['audit@demo.local', 'Alicia Auditor', await hash('audit-demo-123'), 'auditor'],
  ];
  for (const u of users) {
    await pool.query(
      'INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING',
      u,
    );
  }
  await pool.query(`INSERT INTO facilities (code, name) VALUES
    ('CS-001', 'Centro de Salud Xalapa Centro'),
    ('HG-010', 'Hospital General Veracruz - Farmacia')
    ON CONFLICT (code) DO NOTHING`);
  await pool.query(`INSERT INTO medications (code, name, active_ingredient, presentation, unit, min_stock, controlled) VALUES
    ('MED-PARA-500', 'Paracetamol', 'paracetamol', '500 mg tablet', 'tablet', 200, false),
    ('MED-AMOX-500', 'Amoxicillin', 'amoxicillin', '500 mg capsule', 'capsule', 100, false),
    ('MED-METF-850', 'Metformin', 'metformin hydrochloride', '850 mg tablet', 'tablet', 150, false),
    ('MED-INSU-NPH', 'Insulin NPH', 'human insulin isophane', '100 UI/mL vial 10 mL', 'vial', 20, false),
    ('MED-TRAM-50', 'Tramadol', 'tramadol hydrochloride', '50 mg capsule', 'capsule', 30, true)
    ON CONFLICT (code) DO NOTHING`);
  await pool.query(`INSERT INTO lots (medication_id, facility_id, lot_number, expiry_date, quantity)
    SELECT m.id, f.id, v.lot, CURRENT_DATE + v.days, v.qty
      FROM (VALUES
        ('MED-PARA-500','CS-001','PA2401', 20, 120),
        ('MED-PARA-500','CS-001','PA2407', 240, 300),
        ('MED-AMOX-500','CS-001','AM2311', -5, 40),
        ('MED-AMOX-500','CS-001','AM2405', 75, 60),
        ('MED-METF-850','HG-010','MF2402', 400, 500),
        ('MED-INSU-NPH','HG-010','IN2409', 45, 12),
        ('MED-TRAM-50','HG-010','TR2403', 300, 80)
      ) AS v(med, fac, lot, days, qty)
      JOIN medications m ON m.code = v.med
      JOIN facilities f ON f.code = v.fac
    ON CONFLICT DO NOTHING`);
  // Keep the ledger consistent: every seeded lot gets its opening "receive" movement.
  await pool.query(`INSERT INTO stock_movements (lot_id, type, quantity, reason, user_id)
    SELECT l.id, 'receive', l.quantity, 'Opening balance (seed)', u.id
      FROM lots l CROSS JOIN (SELECT id FROM users WHERE email = 'admin@demo.local') u
     WHERE NOT EXISTS (SELECT 1 FROM stock_movements s WHERE s.lot_id = l.id)`);
  console.log('seed complete');
}

// Run directly with `npm run seed`; the server can also call seed() on boot (SEED_ON_START=true).
if (import.meta.url === `file://${process.argv[1]}`) {
  seed()
    .then(() => pool.end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
