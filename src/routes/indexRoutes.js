const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth } = require('../middlewares/auth');
const dashboardController = require('../controllers/dashboardController');
const settingsController = require('../controllers/settingsController');
const studentRoutes = require('./studentRoutes');
const classRoutes = require('./classRoutes');
const scheduleRoutes = require('./scheduleRoutes');
const tuitionRoutes = require('./tuitionRoutes');
const examRoutes = require('./examRoutes');

const router = express.Router();

router.use(requireAuth);

router.get('/', asyncHandler(dashboardController.getDashboard));

router.get('/settings', asyncHandler(settingsController.getSettings));
router.post('/settings/profile', asyncHandler(settingsController.postProfileSettings));
router.post('/settings/password', asyncHandler(settingsController.postChangePassword));
router.get('/settings/backup', asyncHandler(settingsController.downloadBackup));

router.use('/students', studentRoutes);
router.use('/classes', classRoutes);
router.use('/schedule', scheduleRoutes);
router.use('/tuition', tuitionRoutes);
router.use('/exams', examRoutes);

module.exports = router;
