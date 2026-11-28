import pg from 'pg';
import { randomUUID } from 'node:crypto';

const { Pool } = pg;

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const sampleDoctors = [
  {
    name: 'Dr. Maya Patel',
    specialty: 'Medical Dermatology',
    credentials: 'MD, Board-Certified Dermatologist',
    clinic: 'Harbor Skin Health',
    address: '100 Market Street, San Francisco, CA',
    latitude: 37.7936,
    longitude: -122.3965,
    fee_cents: 8500,
    rating: 4.9,
    years_experience: 12,
    bio: 'Experienced in general dermatology, acne, and skin health.',
  },
  {
    name: 'Dr. Elena Ruiz',
    specialty: 'General Dermatology',
    credentials: 'MD, Dermatology',
    clinic: 'Cedar Dermatology Group',
    address: '25 Mission Street, San Francisco, CA',
    latitude: 37.7891,
    longitude: -122.4012,
    fee_cents: 7000,
    rating: 4.8,
    years_experience: 9,
    bio: 'Provides patient-centered consultations for common skin concerns.',
  },
  {
    name: 'Dr. Jordan Lee',
    specialty: 'Pediatric Dermatology',
    credentials: 'MD, Pediatric Dermatology',
    clinic: 'Northstar Skin Clinic',
    address: '800 Van Ness Avenue, San Francisco, CA',
    latitude: 37.7814,
    longitude: -122.4202,
    fee_cents: 9500,
    rating: 5.0,
    years_experience: 15,
    bio: 'Special interest in skin concerns affecting children and families.',
  },
];

export async function initializeDatabase() {
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      mobile_number TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS doctors (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      specialty TEXT NOT NULL,
      credentials TEXT NOT NULL,
      clinic TEXT NOT NULL,
      address TEXT NOT NULL,
      latitude DOUBLE PRECISION NOT NULL,
      longitude DOUBLE PRECISION NOT NULL,
      fee_cents INTEGER NOT NULL CHECK (fee_cents > 0),
      rating NUMERIC(2,1) NOT NULL,
      years_experience INTEGER NOT NULL,
      bio TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS appointments (
      id UUID PRIMARY KEY,
      patient_id UUID NOT NULL REFERENCES users(id),
      doctor_id UUID NOT NULL REFERENCES doctors(id),
      scheduled_at TIMESTAMPTZ NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_payment'
        CHECK (status IN ('pending_payment', 'confirmed', 'completed', 'cancelled')),
      payment_session_id TEXT UNIQUE,
      doctor_invite_hash TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS registration_tickets (
      token_hash TEXT PRIMARY KEY,
      mobile_number TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS knowledge_chunks (
      id UUID PRIMARY KEY,
      source TEXT NOT NULL,
      content TEXT NOT NULL,
      embedding vector(1536) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS mobile_number TEXT;
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'users' AND column_name = 'email'
      ) THEN
        ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
      END IF;
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'users' AND column_name = 'password_hash'
      ) THEN
        ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
      END IF;
    END $$;
    CREATE UNIQUE INDEX IF NOT EXISTS users_mobile_number_idx
      ON users(mobile_number) WHERE mobile_number IS NOT NULL;
    CREATE INDEX IF NOT EXISTS appointments_patient_idx ON appointments(patient_id, scheduled_at DESC);
    CREATE INDEX IF NOT EXISTS appointments_doctor_idx ON appointments(doctor_id, scheduled_at DESC);
    CREATE INDEX IF NOT EXISTS knowledge_chunks_embedding_idx
      ON knowledge_chunks USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
  `);

  const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM doctors');
  if (rows[0].count === 0) {
    for (const doctor of sampleDoctors) {
      await pool.query(
        `INSERT INTO doctors
          (id, name, specialty, credentials, clinic, address, latitude, longitude,
           fee_cents, rating, years_experience, bio)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [randomUUID(), ...Object.values(doctor)],
      );
    }
  }
}
