const { MongoMemoryServer } = require('mongodb-memory-server');
const db = require('../../src/config/db');

let mongoServer = null;

async function startTestMongo() {
  mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  process.env.MONGODB_URI = uri;
  await db.connectDB(uri);
  return uri;
}

async function stopTestMongo() {
  await db.disconnectDB();
  if (mongoServer) {
    await mongoServer.stop();
    mongoServer = null;
  }
}

module.exports = {
  startTestMongo,
  stopTestMongo
};
