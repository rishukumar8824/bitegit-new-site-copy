const { toPublicAd } = require('../lib/p2p-public-ad');

// The ad lists need no login, so nothing that identifies a merchant's account may be in them.
const storedAd = {
  _id: 'mongo-id',
  id: 'ad_1',
  advertiser: 'trader_one',
  createdByUsername: 'trader_one',
  createdByUserId: 'usr_owner',
  merchantId: 'usr_owner',
  createdByEmail: 'owner@example.com',
  importMeta: { note: 'internal' },
  sellerPhone: '0000000000',
  price: 99,
  minLimit: 100,
  maxLimit: 1000,
  payments: ['UPI'],
  remark: 'Pay from your own account'
};

describe('toPublicAd', () => {
  it('hides email, phone, internal notes and account ids from guests', () => {
    const ad = toPublicAd(storedAd);

    expect(JSON.stringify(ad)).not.toMatch(/owner@example\.com|usr_owner|0000000000|internal|mongo-id/);
    expect(ad).toEqual({
      id: 'ad_1',
      advertiser: 'trader_one',
      createdByUsername: 'trader_one',
      price: 99,
      minLimit: 100,
      maxLimit: 1000,
      payments: ['UPI'],
      remark: 'Pay from your own account'
    });
  });

  it('hides them from other logged-in users too', () => {
    const ad = toPublicAd(storedAd, 'usr_someone_else');

    expect(ad.createdByUserId).toBeUndefined();
    expect(ad.merchantId).toBeUndefined();
    expect(ad.createdByEmail).toBeUndefined();
  });

  it('lets the owner recognise their own ad, still without the email', () => {
    const ad = toPublicAd(storedAd, 'usr_owner');

    expect(ad.createdByUserId).toBe('usr_owner');
    expect(ad.merchantId).toBe('usr_owner');
    expect(ad.createdByEmail).toBeUndefined();
    expect(ad.importMeta).toBeUndefined();
  });

  it('does not treat a guest as the owner of an ad without an owner id', () => {
    expect(toPublicAd({ id: 'ad_2', createdByUserId: '', merchantId: 'usr_x' }, '').merchantId).toBeUndefined();
  });

  it('does not change the stored ad', () => {
    toPublicAd(storedAd);

    expect(storedAd.createdByEmail).toBe('owner@example.com');
  });
});
