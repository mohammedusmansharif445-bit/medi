import 'dotenv/config';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import OpenAI from 'openai';
import { Server } from 'socket.io';
import Stripe from 'stripe';
import { z } from 'zod';
import { initializeDatabase, pool } from './database.js';

const PORT = Number(process.env.PORT || 3001);
const APP_URL = process.env.APP_URL || 'http://localhost:5173';
const WEB_ORIGIN = process.env.WEB_ORIGIN || 'http://localhost:5173';
const JWT_SECRET = process.env.JWT_SECRET
  || (process.env.NODE_ENV === 'production' ? undefined : randomBytes(32).toString('hex'));

if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error('Set JWT_SECRET to a random value of at least 32 characters.');
}

let databaseReady = false;
let databaseError;

const app = express();
app.set('trust proxy', process.env.NODE_ENV === 'production' ? 1 : false);
app.use(helmet());
app.use(cors({ origin: WEB_ORIGIN, credentials: true }));
app.use('/api/payments/webhook', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30 }));
app.use('/api/auth/otp/start', rateLimit({ windowMs: 15 * 60 * 1000, limit: 5 }));
app.use('/api/auth/otp/verify', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }));
app.use('/api/assistant', rateLimit({ windowMs: 60 * 1000, limit: 10 }));

const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;
const openai = process.env.OPENAI_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  : null;
const mobileNumberSchema = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Use international format, for example +14155552671.');
const otpStartSchema = z.object({ mobileNumber: mobileNumberSchema });
const otpVerifySchema = z.object({
  mobileNumber: mobileNumberSchema,
  code: z.string().regex(/^\d{4,10}$/),
});
const registrationSchema = z.object({
  registrationToken: z.string().min(20).max(2048),
  name: z.string().trim().min(2).max(100),
});
const appointmentSchema = z.object({
  doctorId: z.string().uuid(),
  scheduledAt: z.string().datetime({ offset: true }),
});
const questionSchema = z.object({
  question: z.string().trim().min(4).max(2000),
});

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function createAuthToken(user) {
  return jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: '7d' });
}

function setAuthCookie(res, token) {
  res.cookie('dermconnect_session', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

async function authenticate(req, res, next) {
  const token = req.cookies?.dermconnect_session;
  if (!token) return res.status(401).json({ error: 'Please sign in to continue.' });
  try {
    const claims = jwt.verify(token, JWT_SECRET);
    const { rows } = await pool.query(
      'SELECT id, name, mobile_number FROM users WHERE id = $1',
      [claims.sub],
    );
    if (!rows[0]) return res.status(401).json({ error: 'Session is no longer valid.' });
    req.user = rows[0];
    next();
  } catch {
    return res.status(401).json({ error: 'Please sign in again.' });
  }
}

function getTwilioConfig() {
  const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_VERIFY_SERVICE_SID } = process.env;
  if (!TWILIO_ACCOUNT_SID || !TWILIO_AUTH_TOKEN || !TWILIO_VERIFY_SERVICE_SID) {
    return null;
  }
  return {
    accountSid: TWILIO_ACCOUNT_SID,
    authToken: TWILIO_AUTH_TOKEN,
    serviceSid: TWILIO_VERIFY_SERVICE_SID,
  };
}

async function requestTwilioVerify(path, fields) {
  const config = getTwilioConfig();
  if (!config) throw new Error('Twilio Verify is not configured.');
  const credentials = Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64');
  const response = await fetch(
    `https://verify.twilio.com/v2/Services/${config.serviceSid}/${path}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(fields),
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error('SMS verification provider rejected the request.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function distanceInKm(lat1, lon1, lat2, lon2) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const deltaLat = radians(lat2 - lat1);
  const deltaLon = radians(lon2 - lon1);
  const value = Math.sin(deltaLat / 2) ** 2
    + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(deltaLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

app.get('/api/health', (_req, res) => res.status(databaseReady ? 200 : 503).json({
  status: databaseReady ? 'ok' : 'degraded',
  database: databaseReady ? 'connected' : 'unavailable',
  sms: getTwilioConfig() ? 'configured' : 'not_configured',
  ...(databaseError && process.env.NODE_ENV !== 'production'
    ? { databaseError: 'Set DATABASE_URL and ensure PostgreSQL/pgvector is reachable.' }
    : {}),
}));

app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  if (!databaseReady) {
    return res.status(503).json({
      error: 'The application database is unavailable. Configure DATABASE_URL and start PostgreSQL with pgvector.',
    });
  }
  return next();
});

app.post('/api/auth/otp/start', async (req, res, next) => {
  const parsed = otpStartSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter a mobile number in international format, for example +14155552671.' });
  if (!getTwilioConfig()) {
    return res.status(503).json({ error: 'SMS sign-in is not configured. Add the Twilio Verify credentials to the server environment.' });
  }
  try {
    await requestTwilioVerify('Verifications', {
      To: parsed.data.mobileNumber,
      Channel: 'sms',
    });
    return res.json({ ok: true, message: 'A verification code has been sent if this number can receive SMS.' });
  } catch (error) {
    if (error.status && error.status < 500) {
      return res.status(400).json({ error: 'We could not send a code to that number. Check the number and try again.' });
    }
    if (error instanceof TypeError) {
      return res.status(502).json({ error: 'The SMS provider could not be reached. Check the server connection and try again.' });
    }
    return next(error);
  }
});

app.post('/api/auth/otp/verify', async (req, res, next) => {
  const parsed = otpVerifySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter the mobile number and verification code.' });
  if (!getTwilioConfig()) {
    return res.status(503).json({ error: 'SMS sign-in is not configured. Add the Twilio Verify credentials to the server environment.' });
  }
  try {
    const verification = await requestTwilioVerify('VerificationCheck', {
      To: parsed.data.mobileNumber,
      Code: parsed.data.code,
    });
    if (verification.status !== 'approved') {
      return res.status(401).json({ error: 'That code is invalid or expired. Request a new code and try again.' });
    }
    const { rows } = await pool.query(
      'SELECT id, name, mobile_number FROM users WHERE mobile_number = $1',
      [parsed.data.mobileNumber],
    );
    if (!rows[0]) {
      const registrationToken = randomBytes(32).toString('base64url');
      await pool.query('DELETE FROM registration_tickets WHERE expires_at <= NOW()');
      await pool.query(
        `INSERT INTO registration_tickets (token_hash, mobile_number, expires_at)
         VALUES ($1, $2, NOW() + INTERVAL '10 minutes')
         ON CONFLICT (token_hash) DO UPDATE
           SET mobile_number = EXCLUDED.mobile_number, expires_at = EXCLUDED.expires_at`,
        [hashToken(registrationToken), parsed.data.mobileNumber],
      );
      return res.json({ profileRequired: true, registrationToken });
    }
    setAuthCookie(res, createAuthToken(rows[0]));
    return res.json({ user: rows[0] });
  } catch (error) {
    if (error.status && error.status < 500) {
      return res.status(401).json({ error: 'That code is invalid or expired. Request a new code and try again.' });
    }
    return next(error);
  }
});

app.post('/api/auth/complete-registration', async (req, res, next) => {
  const parsed = registrationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter your name to finish creating your account.' });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ticket = await client.query(
        `DELETE FROM registration_tickets
         WHERE token_hash = $1 AND expires_at > NOW()
         RETURNING mobile_number`,
        [hashToken(parsed.data.registrationToken)],
      );
      if (!ticket.rows[0]) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Your verification session expired. Request a new SMS code.' });
      }
      const mobileNumber = ticket.rows[0].mobile_number;
      const inserted = await client.query(
        `INSERT INTO users (id, name, mobile_number)
         VALUES ($1, $2, $3)
         ON CONFLICT (mobile_number) WHERE mobile_number IS NOT NULL DO NOTHING
         RETURNING id, name, mobile_number`,
        [randomUUID(), parsed.data.name, mobileNumber],
      );
      const user = inserted.rows[0] || (await client.query(
        'SELECT id, name, mobile_number FROM users WHERE mobile_number = $1',
        [mobileNumber],
      )).rows[0];
      if (!user) throw new Error('Verified account could not be loaded.');
      await client.query('COMMIT');
      setAuthCookie(res, createAuthToken(user));
      return res.status(inserted.rows[0] ? 201 : 200).json({ user });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    return next(error);
  }
});

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie('dermconnect_session', { path: '/', sameSite: 'lax' });
  return res.json({ ok: true });
});

app.get('/api/auth/me', authenticate, (req, res) => res.json({ user: req.user }));

app.get('/api/doctors', async (req, res, next) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const hasLocation = Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  try {
    const { rows } = await pool.query(
      `SELECT id, name, specialty, credentials, clinic, address, latitude, longitude,
              fee_cents, rating, years_experience, bio
       FROM doctors ORDER BY name`,
    );
    const doctors = rows.map((doctor) => ({
      ...doctor,
      fee_cents: Number(doctor.fee_cents),
      rating: Number(doctor.rating),
      distance_km: hasLocation
        ? Number(distanceInKm(lat, lng, doctor.latitude, doctor.longitude).toFixed(1))
        : null,
    })).sort((a, b) => {
      if (a.distance_km === null) return 0;
      return a.distance_km - b.distance_km;
    });
    return res.json({ doctors, location_used: hasLocation });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/appointments', authenticate, async (req, res, next) => {
  const parsed = appointmentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Choose a doctor and a valid appointment time.' });
  const scheduledAt = new Date(parsed.data.scheduledAt);
  if (scheduledAt.getTime() < Date.now() + 30 * 60 * 1000) {
    return res.status(400).json({ error: 'Choose a time at least 30 minutes from now.' });
  }
  const inviteToken = randomBytes(32).toString('base64url');
  try {
    const id = randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO appointments (id, patient_id, doctor_id, scheduled_at, doctor_invite_hash)
       SELECT $1, $2, d.id, $4, $5 FROM doctors d WHERE d.id = $3
       RETURNING id, doctor_id, scheduled_at, status`,
      [id, req.user.id, parsed.data.doctorId, scheduledAt, hashToken(inviteToken)],
    );
    if (!rows[0]) return res.status(404).json({ error: 'That doctor could not be found.' });
    return res.status(201).json({
      appointment: rows[0],
      doctorInviteUrl: `${APP_URL}/?join=${encodeURIComponent(inviteToken)}`,
      note: 'Share the private clinician invite with your selected doctor after payment is complete.',
    });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/appointments', authenticate, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT a.id, a.scheduled_at, a.status, a.created_at,
              d.name AS doctor_name, d.specialty, d.clinic, d.fee_cents,
              u.mobile_number
       FROM appointments a JOIN doctors d ON d.id = a.doctor_id
       JOIN users u ON u.id = a.patient_id
       WHERE a.patient_id = $1 ORDER BY a.scheduled_at DESC LIMIT 50`,
      [req.user.id],
    );
    return res.json({ appointments: rows });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/payments/checkout', authenticate, async (req, res, next) => {
  const parsed = z.object({ appointmentId: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'A valid appointment is required.' });
  if (!stripe) return res.status(503).json({ error: 'Payments are not configured. Add STRIPE_SECRET_KEY to the server environment.' });
  try {
    const { rows } = await pool.query(
      `SELECT a.id, a.status, d.name AS doctor_name, d.fee_cents
       FROM appointments a JOIN doctors d ON d.id = a.doctor_id
       WHERE a.id = $1 AND a.patient_id = $2`,
      [parsed.data.appointmentId, req.user.id],
    );
    const appointment = rows[0];
    if (!appointment) return res.status(404).json({ error: 'Appointment not found.' });
    if (appointment.status !== 'pending_payment') {
      return res.status(409).json({ error: 'This appointment is not awaiting payment.' });
    }
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: Number(appointment.fee_cents),
          product_data: { name: `Dermatology consultation with ${appointment.doctor_name}` },
        },
      }],
      metadata: { appointmentId: appointment.id },
      success_url: `${APP_URL}/?payment=success&appointmentId=${encodeURIComponent(appointment.id)}`,
      cancel_url: `${APP_URL}/?payment=cancelled`,
    });
    await pool.query(
      'UPDATE appointments SET payment_session_id = $1 WHERE id = $2',
      [session.id, appointment.id],
    );
    return res.json({ checkoutUrl: session.url });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/payments/webhook', async (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).send('Payment webhook is not configured.');
  }
  let event;
  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      req.headers['stripe-signature'],
      process.env.STRIPE_WEBHOOK_SECRET,
    );
  } catch {
    return res.status(400).send('Invalid payment webhook signature.');
  }
  const session = event.data.object;
  if (event.type === 'checkout.session.completed' && session.payment_status === 'paid') {
    await pool.query(
      `UPDATE appointments SET status = 'confirmed'
       WHERE id = $1 AND payment_session_id = $2 AND status = 'pending_payment'`,
      [session.metadata?.appointmentId, session.id],
    );
  }
  return res.json({ received: true });
});

app.post('/api/video/token', async (req, res, next) => {
  const parsed = z.object({ inviteToken: z.string().min(32).max(256) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'A valid clinician invite is required.' });
  try {
    const { rows } = await pool.query(
      `SELECT a.id, u.name AS patient_name, u.mobile_number AS patient_mobile_number
       FROM appointments a JOIN users u ON u.id = a.patient_id
       WHERE a.doctor_invite_hash = $1 AND a.status = 'confirmed'`,
      [hashToken(parsed.data.inviteToken)],
    );
    if (!rows[0]) return res.status(403).json({ error: 'Invite is invalid or the consultation is not yet paid.' });
    return res.json({
      token: jwt.sign(
        { appointmentId: rows[0].id, role: 'clinician' },
        JWT_SECRET,
        { expiresIn: '2h' },
      ),
      patient: {
        name: rows[0].patient_name,
        mobileNumber: rows[0].patient_mobile_number,
      },
    });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/video/patient-token', authenticate, async (req, res, next) => {
  const parsed = z.object({ appointmentId: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'A valid appointment is required.' });
  try {
    const { rows } = await pool.query(
      `SELECT id FROM appointments
       WHERE id = $1 AND patient_id = $2 AND status = 'confirmed'`,
      [parsed.data.appointmentId, req.user.id],
    );
    if (!rows[0]) return res.status(403).json({ error: 'This consultation is not confirmed or does not belong to you.' });
    return res.json({
      token: jwt.sign(
        { appointmentId: rows[0].id, role: 'patient' },
        JWT_SECRET,
        { expiresIn: '2h' },
      ),
    });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/assistant/ask', authenticate, async (req, res, next) => {
  const parsed = questionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Ask a question between 4 and 2,000 characters.' });
  if (!openai) return res.status(503).json({ error: 'The RAG assistant is not configured. Add OPENAI_API_KEY and ingest the knowledge base.' });
  try {
    const embeddingResponse = await openai.embeddings.create({
      model: process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
      input: parsed.data.question,
    });
    const vector = `[${embeddingResponse.data[0].embedding.join(',')}]`;
    const { rows: sources } = await pool.query(
      `SELECT source, content, 1 - (embedding <=> $1::vector) AS similarity
       FROM knowledge_chunks ORDER BY embedding <=> $1::vector LIMIT 4`,
      [vector],
    );
    if (sources.length === 0) {
      return res.status(503).json({ error: 'No RAG knowledge has been indexed yet. Run npm run ingest:knowledge.' });
    }
    const referenceText = sources.map((item, index) => `[${index + 1}] ${item.content}`).join('\n\n');
    const completion = await openai.chat.completions.create({
      model: process.env.OPENAI_CHAT_MODEL || 'gpt-4o-mini',
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: 'You provide brief, cautious general skin-care education using only the supplied reference excerpts. Never diagnose, identify a condition from a photo, prescribe medication, or imply this is a substitute for a licensed clinician. If the references do not answer, say so. Include bracketed source numbers for factual claims. Encourage urgent care for emergency symptoms.',
        },
        {
          role: 'user',
          content: `Question: ${parsed.data.question}\n\nReference excerpts:\n${referenceText}`,
        },
      ],
    });
    return res.json({
      answer: completion.choices[0]?.message?.content || 'I could not produce an answer from the available sources.',
      sources: sources.map((item, index) => ({ id: index + 1, title: item.source })),
      disclaimer: 'General education only — not a diagnosis or medical advice.',
    });
  } catch (error) {
    return next(error);
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  if (error instanceof SyntaxError && 'body' in error) {
    return res.status(400).json({ error: 'Request body must be valid JSON.' });
  }
  return res.status(500).json({ error: 'The request could not be completed. Please try again.' });
});

async function start() {
  try {
    await initializeDatabase();
    databaseReady = true;
  } catch (error) {
    databaseError = error;
    if (process.env.NODE_ENV === 'production') throw error;
    console.error('DermConnect database is unavailable. API requests will return a setup error until PostgreSQL is configured.');
  }
  const server = app.listen(PORT, () => {
    console.log(`DermConnect API listening on http://localhost:${PORT}`);
    if (!getTwilioConfig()) {
      console.warn('Twilio Verify is not configured. SMS sign-in is unavailable until TWILIO_* settings are added.');
    }
  });
  const io = new Server(server, {
    cors: { origin: WEB_ORIGIN, credentials: true },
  });

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Authentication required.'));
      socket.data.claims = jwt.verify(token, JWT_SECRET);
      if (!socket.data.claims.appointmentId) return next(new Error('Invalid video session.'));
      return next();
    } catch {
      return next(new Error('Video session expired. Reopen the consultation link.'));
    }
  });

  io.on('connection', (socket) => {
    const room = `appointment:${socket.data.claims.appointmentId}`;
    socket.join(room);
    socket.to(room).emit('peer-ready');
    for (const eventName of ['offer', 'answer', 'ice-candidate']) {
      socket.on(eventName, (payload) => {
        socket.to(room).emit(eventName, payload);
      });
    }
    socket.on('disconnect', () => socket.to(room).emit('peer-left'));
  });
}

start().catch(async (error) => {
  console.error('DermConnect failed to start:', error);
  await pool.end();
  process.exitCode = 1;
});
