const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const tuitionController = require('../controllers/tuitionController');

const router = express.Router();

router.get('/', asyncHandler(tuitionController.getTuitionIndex));
router.post('/summarize', asyncHandler(tuitionController.postSummarize));
router.post('/lock-month', asyncHandler(tuitionController.postToggleMonthLock));
router.post('/zalo-template', asyncHandler(tuitionController.postSaveZaloTemplate));
router.get('/export', asyncHandler(tuitionController.getExportCsv));

router.post('/invoices/:id/pay-full', asyncHandler(tuitionController.postMarkPaidFull));
router.post('/invoices/:id/payment', asyncHandler(tuitionController.postRecordPayment));
router.post('/invoices/:id/reset-payment', asyncHandler(tuitionController.postResetPayment));
router.post('/invoices/:id/zalo-message', asyncHandler(tuitionController.postSaveInvoiceZaloMessage));
router.post('/invoices/:id/zalo-sent', asyncHandler(tuitionController.postMarkZaloSent));
router.post('/invoices/:id/rotate-token', asyncHandler(tuitionController.postRotateToken));

module.exports = router;
