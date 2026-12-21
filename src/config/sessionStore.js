const session = require('express-session');
const mongoose = require('mongoose');
const { AppSession } = require('../models');

const DEFAULT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const TOUCH_THROTTLE_MS = 60 * 60 * 1000; // Chỉ cập nhật lại expired_at xuống MongoDB tối đa 1 lần / giờ mỗi phiên
const READ_CACHE_TTL_MS = 3000;
const MAX_READ_CACHE_SIZE = 200;

class MongoSessionStore extends session.Store {
  constructor() {
    super();
    this._cache = new Map();
  }

  _setCache(sid, sessObj, expiredAtMs) {
    if (this._cache.size >= MAX_READ_CACHE_SIZE) {
      const oldestKey = this._cache.keys().next().value;
      if (oldestKey !== undefined) this._cache.delete(oldestKey);
    }
    this._cache.set(sid, {
      sessStr: JSON.stringify(sessObj),
      expiredAtMs,
      cachedUntil: Date.now() + READ_CACHE_TTL_MS
    });
  }

  get(sid, callback) {
    if (mongoose.connection.readyState !== 1) {
      return callback(null, null);
    }

    const now = Date.now();
    const cached = this._cache.get(sid);
    if (cached && now < cached.cachedUntil && cached.expiredAtMs > now) {
      return callback(null, JSON.parse(cached.sessStr));
    }

    AppSession.findOne({ sid })
      .lean()
      .then((row) => {
        if (!row) {
          this._cache.delete(sid);
          return callback(null, null);
        }
        const expMs = row.expired_at ? new Date(row.expired_at).getTime() : 0;
        if (expMs && expMs <= Date.now()) {
          this.destroy(sid, () => callback(null, null));
          return;
        }
        const parsed = JSON.parse(row.sess);
        this._setCache(sid, parsed, expMs || Date.now() + DEFAULT_MAX_AGE_MS);
        return callback(null, parsed);
      })
      .catch((err) => callback(err));
  }

  set(sid, sess, callback) {
    if (mongoose.connection.readyState !== 1) {
      if (callback) callback(null);
      return;
    }

    const maxAge = sess?.cookie?.maxAge || DEFAULT_MAX_AGE_MS;
    const expiredAt = new Date(Date.now() + maxAge);
    const sessJson = JSON.stringify(sess);
    this._setCache(sid, sess, expiredAt.getTime());

    AppSession.findOneAndUpdate(
      { sid },
      { sid, sess: sessJson, expired_at: expiredAt },
      { upsert: true }
    )
      .then(() => callback && callback(null))
      .catch((err) => callback && callback(err));
  }

  touch(sid, sess, callback) {
    if (mongoose.connection.readyState !== 1) {
      if (callback) callback(null);
      return;
    }

    const maxAge = sess?.cookie?.maxAge || DEFAULT_MAX_AGE_MS;
    const targetExpMs = Date.now() + maxAge;
    const cached = this._cache.get(sid);

    // Nếu thời hạn lưu trong DB chỉ mới trôi qua < 1 giờ thì bỏ qua lệnh ghi MongoDB thừa trên mỗi request
    if (cached && targetExpMs - cached.expiredAtMs < TOUCH_THROTTLE_MS) {
      if (callback) callback(null);
      return;
    }

    const expiredAt = new Date(targetExpMs);
    if (cached) {
      cached.expiredAtMs = targetExpMs;
    }

    AppSession.updateOne({ sid }, { $set: { expired_at: expiredAt } })
      .then(() => callback && callback(null))
      .catch((err) => callback && callback(err));
  }

  destroy(sid, callback) {
    this._cache.delete(sid);
    if (mongoose.connection.readyState !== 1) {
      if (callback) callback(null);
      return;
    }

    AppSession.deleteOne({ sid })
      .then(() => callback && callback(null))
      .catch((err) => callback && callback(err));
  }
}

module.exports = MongoSessionStore;
