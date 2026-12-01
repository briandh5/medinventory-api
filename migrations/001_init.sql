-- Core schema: users, facilities, medication catalog, lots, stock movements, audit log.

CREATE TYPE user_role AS ENUM ('admin', 'pharmacist', 'auditor');
CREATE TYPE movement_type AS ENUM ('receive', 'dispense', 'adjust', 'dispose');

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role          user_role NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A facility is a health center, hospital pharmacy or warehouse that holds stock.
CREATE TABLE facilities (
  id         SERIAL PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE medications (
  id                SERIAL PRIMARY KEY,
  code              TEXT NOT NULL UNIQUE,
  name              TEXT NOT NULL,
  active_ingredient TEXT NOT NULL,
  presentation      TEXT NOT NULL,          -- e.g. "500 mg tablet"
  unit              TEXT NOT NULL DEFAULT 'unit',
  min_stock         INTEGER NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  controlled        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE lots (
  id            SERIAL PRIMARY KEY,
  medication_id INTEGER NOT NULL REFERENCES medications(id),
  facility_id   INTEGER NOT NULL REFERENCES facilities(id),
  lot_number    TEXT NOT NULL,
  expiry_date   DATE NOT NULL,
  quantity      INTEGER NOT NULL CHECK (quantity >= 0),  -- the database itself refuses negative stock
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (medication_id, facility_id, lot_number)
);
CREATE INDEX lots_fefo_idx ON lots (facility_id, medication_id, expiry_date) WHERE quantity > 0;

-- Every change in stock is a movement; lots.quantity is the running balance.
CREATE TABLE stock_movements (
  id         BIGSERIAL PRIMARY KEY,
  lot_id     INTEGER NOT NULL REFERENCES lots(id),
  type       movement_type NOT NULL,
  quantity   INTEGER NOT NULL CHECK (quantity <> 0),   -- signed: + in, - out
  reason     TEXT,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_lot_idx ON stock_movements (lot_id, created_at);

-- Append-only audit trail: who did what, to which record, when, with before/after snapshots.
CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id),
  action      TEXT NOT NULL,                 -- e.g. "lot.receive", "stock.dispense"
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  before      JSONB,
  after       JSONB,
  request_id  TEXT,
  ip          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);

CREATE FUNCTION audit_log_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_immutable();
