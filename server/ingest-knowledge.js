import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import OpenAI from 'openai';
import { initializeDatabase, pool } from './database.js';

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) {
  throw new Error('OPENAI_API_KEY is required to ingest RAG knowledge.');
}

const client = new OpenAI({ apiKey });
const source = 'skin-care-basics.md';
const contents = await readFile(resolve('server/knowledge', source), 'utf8');
const chunks = contents.split(/\n\s*\n/).map((chunk) => chunk.trim()).filter(Boolean);

try {
  await initializeDatabase();
  await pool.query('DELETE FROM knowledge_chunks WHERE source = $1', [source]);
  for (const content of chunks) {
    const response = await client.embeddings.create({
      model: process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small',
      input: content,
    });
    const vector = `[${response.data[0].embedding.join(',')}]`;
    await pool.query(
      'INSERT INTO knowledge_chunks (id, source, content, embedding) VALUES ($1, $2, $3, $4::vector)',
      [randomUUID(), source, content, vector],
    );
  }
  console.log(`Ingested ${chunks.length} knowledge chunks from ${source}.`);
} finally {
  await pool.end();
}
