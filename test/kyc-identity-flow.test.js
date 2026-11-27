const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient } = require('mongodb');
const { createAdminStore } = require('../admin/services/admin-store');
const { createRepositories } = require('../lib/repositories');
const { encryptMediaDataUrl } = require('../lib/crypto-utils');

// Vantage-style identity fields + separate "Residency Address" review, against real (in-memory) MongoDB.
process.env.MASTER_ENCRYPTION_KEY = process.env.MASTER_ENCRYPTION_KEY || 'a'.repeat(64);

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let mongod;
let client;
let cols;
let repos;
let adminStore;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  client = new MongoClient(mongod.getUri());
  await client.connect();
  const db = client.db('kyc_identity_test');
  cols = {
    adminUserProfiles: db.collection('admin_user_profiles'),
    adminKycDocuments: db.collection('admin_kyc_documents'),
    p2pKycRequests: db.collection('p2p_kyc_requests'),
    p2pKycMedia: db.collection('p2p_kyc_media'),
    p2pCredentials: db.collection('p2p_credentials')
  };
  repos = createRepositories(cols);
  adminStore = createAdminStore({ collections: cols, repos, walletService: null, tokenService: null, isDbConnected: () => true });
}, 60000);

afterAll(async () => {
  if (client) await client.close();
  if (mongod) await mongod.stop();
});

afterEach(async () => {
  await Promise.all(Object.values(cols).map((c) => c.deleteMany({})));
});

async function submitIdentity(userId, extra = {}) {
  await repos.saveP2PKycMedia(userId, 'kyc_1', { aadhaarFront: encryptMediaDataUrl(PNG), aadhaarBack: null, selfie: null, video: null });
  await repos.upsertP2PKycRequest(userId, `${userId}@example.com`, {
    requestId: 'kyc_1', status: 'PENDING_REVIEW', firstName: 'Asha', middleName: 'K', lastName: 'Rao',
    fullName: 'Asha K Rao', nationality: 'in', dateOfBirth: '1995-04-12', docType: 'passport', issuingCountry: 'in',
    aadhaarFrontImage: '1', ...extra
  });
}

describe('identity details', () => {
  test('upsertP2PKycRequest keeps the new fields, normalised', async () => {
    await submitIdentity('usr_a');
    const doc = await cols.p2pKycRequests.findOne({ userId: 'usr_a' });
    expect(doc).toMatchObject({ middleName: 'K', nationality: 'IN', docType: 'PASSPORT', issuingCountry: 'IN' });
  });

  test('admin getKycDocuments exposes details and flags', async () => {
    await submitIdentity('usr_a');
    const d = await adminStore.getKycDocuments('usr_a', { only: 'none' });
    expect(d.details).toEqual({ firstName: 'Asha', middleName: 'K', lastName: 'Rao', nationality: 'IN', dob: '1995-04-12', docType: 'PASSPORT', issuingCountry: 'IN' });
    expect(d.hasAadhaarFront).toBe(true);
    expect(d.hasAadhaarBack).toBe(false);
    expect(d.hasAddress).toBe(false);
    expect(d.address.status).toBe('none');
  });

  test('legacy submission (no docType) still works', async () => {
    await cols.p2pKycRequests.insertOne({ userId: 'usr_old', status: 'PENDING_REVIEW', fullName: 'Old User', dateOfBirth: '1990-01-01', createdAt: new Date() });
    const d = await adminStore.getKycDocuments('usr_old', { only: 'none' });
    expect(d.fullName).toBe('Old User');
    expect(d.details.docType).toBe('');
  });
});

describe('residency address review', () => {
  test('save -> pending -> approve; image readable by admin', async () => {
    await submitIdentity('usr_a');
    await repos.saveP2PKycAddress('usr_a', encryptMediaDataUrl(PNG));
    expect((await repos.getP2PKycAddressMeta('usr_a')).status).toBe('pending');

    const docs = await adminStore.getKycDocuments('usr_a', { only: 'address' });
    expect(docs.hasAddress).toBe(true);
    expect(docs.addressImage).toBe(PNG);

    const res = await adminStore.reviewKycAddress('usr_a', 'approved', '', 'admin1');
    expect(res.status).toBe('approved');
    await expect(adminStore.reviewKycAddress('usr_a', 'approved', '', 'admin1')).rejects.toMatchObject({ statusCode: 409 });
  });

  test('reject needs a reason, stores it, and re-upload resets to pending', async () => {
    await repos.saveP2PKycAddress('usr_b', encryptMediaDataUrl(PNG));
    await expect(adminStore.reviewKycAddress('usr_b', 'rejected', '  ', 'a')).rejects.toMatchObject({ statusCode: 400 });
    await adminStore.reviewKycAddress('usr_b', 'rejected', 'blurry', 'a');
    expect(await repos.getP2PKycAddressMeta('usr_b')).toMatchObject({ status: 'rejected', reason: 'blurry' });
    await repos.saveP2PKycAddress('usr_b', encryptMediaDataUrl(PNG));
    expect(await repos.getP2PKycAddressMeta('usr_b')).toMatchObject({ status: 'pending', reason: null });
  });

  test('address review does not touch identity media and vice versa', async () => {
    await submitIdentity('usr_a');
    await repos.saveP2PKycAddress('usr_a', encryptMediaDataUrl(PNG));
    await submitIdentity('usr_a'); // identity re-submit runs saveP2PKycMedia again
    expect((await repos.getP2PKycAddressMeta('usr_a')).status).toBe('pending');
  });

  test('no address -> 404', async () => {
    await expect(adminStore.reviewKycAddress('nobody', 'approved', '', 'a')).rejects.toMatchObject({ statusCode: 404 });
  });
});
