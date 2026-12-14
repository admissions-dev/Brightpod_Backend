'use strict';
/**
 * BrightPod – MongoDB access for enquiries and admission applications.
 * Uses the official mongodb driver and MONGODB_URI from the environment.
 */
const { MongoClient } = require('mongodb');

let client = null;
let db = null;
let enquiries = null;
let admissions = null;

function isReady() {
  return Boolean(client && db && enquiries && admissions);
}

async function connect(uri, dbName) {
  if (!uri || !String(uri).trim()) {
    throw new Error('MONGODB_URI is not set. Add it to your .env file.');
  }
  client = new MongoClient(uri, {
    serverSelectionTimeoutMS: 10000,
    connectTimeoutMS: 10000
  });
  try {
    await client.connect();
    await client.db('admin').command({ ping: 1 });
  } catch (e) {
    try { await client.close(); } catch (_) { /* ignore */ }
    client = null;
    throw new Error('MongoDB connection failed: ' + e.message);
  }

  const name = dbName || process.env.MONGODB_DB || '';
  db = name ? client.db(name) : client.db();
  // Connection strings without a path default to "test"; use a clear app database.
  if (!name && db.databaseName === 'test') db = client.db('brightpod');

  enquiries = db.collection('enquiries');
  admissions = db.collection('admissions');

  await Promise.all([
    enquiries.createIndex({ createdAt: -1 }),
    enquiries.createIndex({ id: 1 }, { unique: true }),
    admissions.createIndex({ createdAt: -1 }),
    admissions.createIndex({ id: 1 }, { unique: true }),
    admissions.createIndex({ regNo: 1 }, { unique: true }),
    admissions.createIndex({ dob: 1, createdAt: -1 })
  ]);

  return db;
}

async function close() {
  if (!client) return;
  const c = client;
  client = null;
  db = null;
  enquiries = null;
  admissions = null;
  await c.close();
}

function requireReady() {
  if (!isReady()) {
    const err = new Error('Database is not available. Please try again shortly.');
    err.status = 503;
    throw err;
  }
}

function publicDoc(doc) {
  if (!doc) return null;
  const out = { ...doc };
  delete out._id;
  return out;
}

function collection(kind) {
  requireReady();
  if (kind === 'enquiries') return enquiries;
  if (kind === 'admissions') return admissions;
  throw new Error('Unknown collection: ' + kind);
}

async function insertEnquiry(row) {
  requireReady();
  await enquiries.insertOne({ ...row });
  return publicDoc(row);
}

async function insertAdmission(row) {
  requireReady();
  await admissions.insertOne({ ...row });
  return publicDoc(row);
}

async function findDuplicateAdmission(rec, windowMs = 600e3) {
  requireReady();
  const since = new Date(Date.now() - windowMs).toISOString();
  const parentMobile = rec.fatherMobile || rec.motherMobile || '';
  if (!parentMobile) return null;
  const rows = await admissions.find({
    createdAt: { $gte: since },
    dob: rec.dob,
    $or: [{ fatherMobile: parentMobile }, { motherMobile: parentMobile }]
  }).project({ _id: 0 }).toArray();
  const name = String(rec.childName || '').toLowerCase();
  return rows.find((x) => String(x.childName || '').toLowerCase() === name) || null;
}

async function nextRegNo(year) {
  requireReady();
  const prefix = 'BP-' + year + '-';
  const last = await admissions
    .find({ regNo: { $regex: '^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') } })
    .project({ regNo: 1, _id: 0 })
    .sort({ regNo: -1 })
    .limit(1)
    .toArray();
  const seq = last.length ? (Number(String(last[0].regNo).split('-')[2]) || 0) + 1 : 1;
  return prefix + String(seq).padStart(4, '0');
}

async function listNewest(kind) {
  const rows = await collection(kind)
    .find({})
    .project({ _id: 0 })
    .sort({ createdAt: -1 })
    .toArray();
  return rows;
}

async function findById(kind, id) {
  return publicDoc(await collection(kind).findOne({ id }, { projection: { _id: 0 } }));
}

async function updateById(kind, id, patch) {
  const col = collection(kind);
  const result = await col.findOneAndUpdate(
    { id },
    { $set: patch },
    { returnDocument: 'after', projection: { _id: 0 } }
  );
  // Driver v6 may return the document directly or under .value depending on version options.
  const doc = result && result.value !== undefined ? result.value : result;
  return publicDoc(doc);
}

async function deleteById(kind, id) {
  const result = await collection(kind).deleteOne({ id });
  return result.deletedCount > 0;
}

module.exports = {
  connect,
  close,
  isReady,
  insertEnquiry,
  insertAdmission,
  findDuplicateAdmission,
  nextRegNo,
  listNewest,
  findById,
  updateById,
  deleteById
};
