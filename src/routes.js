const express = require('express');
const { createBatch } = require('./controllers/batchController');
const { createOrder, confirmOrder } = require('./controllers/orderController');
const { reconcile } = require('./controllers/reconcileController');

const router = express.Router();

router.post('/batches', createBatch);
router.post('/orders', createOrder);
router.post('/orders/:id/confirm', confirmOrder);
router.get('/reconcile', reconcile);

module.exports = router;
