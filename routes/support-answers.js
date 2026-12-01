'use strict';

/**
 * Answers the admin teaches the app's assistant (Bitco AI):
 *   GET    /api/support/answers            public — the active ones
 *   GET    /api/admin/support/answers      admin  — all of them
 *   POST   /api/admin/support/answers      admin  — add one
 *   PUT    /api/admin/support/answers/:id  admin  — change one
 *   DELETE /api/admin/support/answers/:id  admin  — remove one
 *
 * One document per answer in `app_meta` (kind: 'support_answer'), so two admins
 * editing different answers never overwrite each other. Everyone using the app
 * can read these, so they must not hold anything about a particular user.
 */

const crypto = require('crypto');

const KIND = 'support_answer';
const MAX_ANSWERS = 300;
const EDITOR_ROLES = ['SUPER_ADMIN', 'SUPPORT_ADMIN'];

function sanitizeAnswer(input = {}) {
  const question = String(input.question || '').trim().slice(0, 200);
  const answer = String(input.answer || '').trim().slice(0, 1500);
  const raw = Array.isArray(input.keywords) ? input.keywords.join(',') : String(input.keywords || '');
  const keywords = [...new Set(raw.split(/[,\n]/).map((k) => k.trim().toLowerCase()).filter((k) => k.length >= 3))]
    .slice(0, 20)
    .map((k) => k.slice(0, 60));
  if (question.length < 5) return { error: 'Write the question (at least 5 characters).' };
  if (answer.length < 10) return { error: 'Write the answer (at least 10 characters).' };
  return { value: { question, answer, keywords, active: input.active !== false } };
}

const publicShape = (doc) => ({ id: doc.id, question: doc.question, keywords: doc.keywords || [], answer: doc.answer });
const adminShape = (doc) => ({ ...publicShape(doc), active: doc.active !== false, updatedAt: doc.updatedAt, updatedBy: doc.updatedBy || '' });

function registerSupportAnswerRoutes(app, deps = {}) {
  if (!app) throw new Error('Express app is required.');
  const { requiresAdminSession, getCollections } = deps;
  if (typeof getCollections !== 'function') throw new Error('getCollections is required.');

  const store = () => getCollections().appMeta;
  const list = (filter) => store().find({ kind: KIND, ...filter }).sort({ updatedAt: -1 }).limit(MAX_ANSWERS).toArray();
  const fail = (res, err) => {
    console.error('[support-answers]', err && err.message);
    return res.status(500).json({ message: 'Could not update the answers.' });
  };

  app.get('/api/support/answers', async (req, res) => {
    try {
      const docs = await list({ active: true });
      res.set('Cache-Control', 'public, max-age=60');
      return res.json({ answers: docs.map(publicShape) });
    } catch (err) {
      console.error('[support-answers]', err && err.message);
      return res.status(503).json({ message: 'Answers are unavailable right now.' });
    }
  });

  if (typeof requiresAdminSession !== 'function') return;

  // Only support staff and super admins change what every user is told.
  const mayEdit = (req, res, next) => {
    const role = String(req.adminAuth?.adminRole || '').toUpperCase();
    if (role && !EDITOR_ROLES.includes(role)) return res.status(403).json({ message: 'Your admin role cannot edit answers.' });
    return next();
  };
  const editor = (req) => String(req.adminAuth?.adminEmail || 'admin');

  app.get('/api/admin/support/answers', requiresAdminSession, async (req, res) => {
    try {
      return res.json({ answers: (await list({})).map(adminShape) });
    } catch (err) {
      return fail(res, err);
    }
  });

  app.post('/api/admin/support/answers', requiresAdminSession, mayEdit, async (req, res) => {
    const clean = sanitizeAnswer(req.body);
    if (clean.error) return res.status(400).json({ message: clean.error });
    try {
      if ((await store().countDocuments({ kind: KIND })) >= MAX_ANSWERS) {
        return res.status(400).json({ message: `No more than ${MAX_ANSWERS} answers. Remove an old one first.` });
      }
      const id = `ans_${crypto.randomBytes(8).toString('hex')}`;
      const doc = { key: `${KIND}:${id}`, kind: KIND, id, ...clean.value, updatedAt: new Date(), updatedBy: editor(req) };
      await store().insertOne({ ...doc });
      return res.json({ message: 'Answer added.', answer: adminShape(doc) });
    } catch (err) {
      return fail(res, err);
    }
  });

  app.put('/api/admin/support/answers/:id', requiresAdminSession, mayEdit, async (req, res) => {
    const clean = sanitizeAnswer(req.body);
    if (clean.error) return res.status(400).json({ message: clean.error });
    try {
      const result = await store().updateOne(
        { kind: KIND, id: String(req.params.id) },
        { $set: { ...clean.value, updatedAt: new Date(), updatedBy: editor(req) } }
      );
      if (!result.matchedCount) return res.status(404).json({ message: 'Answer not found.' });
      return res.json({ message: 'Answer saved.' });
    } catch (err) {
      return fail(res, err);
    }
  });

  app.delete('/api/admin/support/answers/:id', requiresAdminSession, mayEdit, async (req, res) => {
    try {
      const result = await store().deleteOne({ kind: KIND, id: String(req.params.id) });
      if (!result.deletedCount) return res.status(404).json({ message: 'Answer not found.' });
      return res.json({ message: 'Answer removed.' });
    } catch (err) {
      return fail(res, err);
    }
  });
}

module.exports = { registerSupportAnswerRoutes, sanitizeAnswer };
