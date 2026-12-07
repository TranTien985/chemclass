const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const studentController = require('../controllers/studentController');

const router = express.Router();

router.get('/', asyncHandler(studentController.listStudents));
router.get('/new', studentController.getNewStudent);
router.post('/bulk', asyncHandler(studentController.postBulkActionStudents));
router.post('/', asyncHandler(studentController.postCreateStudent));
router.get('/:id', asyncHandler(studentController.getStudentDetail));
router.get('/:id/edit', asyncHandler(studentController.getEditStudent));
router.post('/:id', asyncHandler(studentController.postUpdateStudent));
router.post('/:id/toggle-status', asyncHandler(studentController.postToggleStatus));
router.post('/:id/delete', asyncHandler(studentController.postDeleteStudent));

module.exports = router;
