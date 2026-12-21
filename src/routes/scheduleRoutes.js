const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const scheduleController = require('../controllers/scheduleController');

const router = express.Router();

router.get('/', asyncHandler(scheduleController.getSchedule));
router.get('/export.ics', asyncHandler(scheduleController.getDownloadIcs));
router.post('/calendar-token/rotate', asyncHandler(scheduleController.postRotateCalendarToken));
router.post('/generate', asyncHandler(scheduleController.postGenerateSessions));
router.post('/sessions', asyncHandler(scheduleController.postCreateSession));

router.get('/sessions/:id', asyncHandler(scheduleController.getSessionDetail));
router.post('/sessions/:id/quick-status', asyncHandler(scheduleController.postQuickSessionStatus));
router.post('/sessions/:id/attendance', asyncHandler(scheduleController.postSaveAttendance));
router.post('/sessions/:id/update', asyncHandler(scheduleController.postUpdateSession));
router.post('/sessions/:id/move', asyncHandler(scheduleController.postMoveSession));
router.post('/sessions/:id/cancel', asyncHandler(scheduleController.postCancelSession));
router.post('/sessions/:id/restore', asyncHandler(scheduleController.postRestoreSession));
router.post('/sessions/:id/delete', asyncHandler(scheduleController.postDeleteSession));

module.exports = router;
