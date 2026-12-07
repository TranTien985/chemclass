const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const classController = require('../controllers/classController');

const router = express.Router();

router.get('/', asyncHandler(classController.listClasses));
router.get('/new', asyncHandler(classController.getNewClass));
router.post('/bulk', asyncHandler(classController.postBulkActionClasses));
router.post('/', asyncHandler(classController.postCreateClass));
router.get('/:id', asyncHandler(classController.getClassDetail));
router.get('/:id/edit', asyncHandler(classController.getEditClass));
router.post('/:id', asyncHandler(classController.postUpdateClass));
router.post('/:id/delete', asyncHandler(classController.postDeleteClass));

// Quản lý học sinh trực tiếp bên trong Lớp học
router.post('/:id/students/create', asyncHandler(classController.postCreateStudentInClass));
router.post('/:id/students/:studentId/update', asyncHandler(classController.postUpdateStudentInClass));
router.post('/:id/students/:studentId/remove', asyncHandler(classController.postRemoveStudentFromClass));
router.post('/:id/students/:studentId/rejoin', asyncHandler(classController.postRejoinStudentToClass));
router.post('/:id/students', asyncHandler(classController.postAddStudentsToClass));

module.exports = router;
