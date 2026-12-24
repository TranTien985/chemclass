const express = require('express');
const multer = require('multer');
const asyncHandler = require('../utils/asyncHandler');
const examController = require('../controllers/examController');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }
});

router.get('/', asyncHandler(examController.listExams));
router.get('/anti-cheat-demo', examController.getAntiCheatDemo);
router.get('/new', asyncHandler(examController.getNewExam));
router.post('/parse-file', upload.single('exam_file'), asyncHandler(examController.postParseFile));
router.post('/', asyncHandler(examController.postCreateExam));

router.get('/:id/edit', asyncHandler(examController.getEditExam));
router.post('/:id', asyncHandler(examController.postUpdateExam));
router.get('/:id/config', asyncHandler(examController.getOnlineConfig));
router.post('/:id/config', asyncHandler(examController.postOnlineConfig));
router.post('/:id/toggle-open', asyncHandler(examController.postToggleOpen));
router.post('/:id/delete', asyncHandler(examController.postDeleteExam));

router.get('/:id/results', asyncHandler(examController.getExamResults));
router.get('/:id/export', asyncHandler(examController.getExportResultsCsv));
router.get('/:id/submissions/:submissionId', asyncHandler(examController.getSubmissionDetail));
router.post('/:id/submissions/:submissionId/regrant', asyncHandler(examController.postRegrantAttempt));
router.post('/:id/submissions/:submissionId/delete', asyncHandler(examController.postDeleteSubmission));

module.exports = router;
