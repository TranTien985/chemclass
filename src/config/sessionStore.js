const session = require('express-session');
const mongoose = require('mongoose');
const { AppSession } = require('../models');

class MongoSessionStore extends session.Store {
  get(sid, callback) {
    if (mongoose.connection.readyState !== 1) {
      return callback(null, null);
    }

    AppSession.findOne({ sid })
      .lean()
      .then((row) => {
        if (!row) return callback(null, null);
        if (row.expired_at && new Date(row.expired_at).getTime() <= Date.now()) {
          this.destroy(sid, () => callback(null, null));
          return;
        }
        return callback(null, JSON.parse(row.sess));
      })
      .catch((err) => callback(err));
  }

  set(sid, sess, callback) {
    if (mongoose.connection.readyState !== 1) {
      if (callback) callback(null);
      return;
    }

    const maxAge = sess?.cookie?.maxAge || 14 * 24 * 60 * 60 * 1000;
    const expiredAt = new Date(Date.now() + maxAge);

    AppSession.findOneAndUpdate(
      { sid },
      { sid, sess: JSON.stringify(sess), expired_at: expiredAt },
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

    const maxAge = sess?.cookie?.maxAge || 14 * 24 * 60 * 60 * 1000;
    const expiredAt = new Date(Date.now() + maxAge);

    AppSession.updateOne({ sid }, { $set: { expired_at: expiredAt } })
      .then(() => callback && callback(null))
      .catch((err) => callback && callback(err));
  }

  destroy(sid, callback) {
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
