const express = require('express');
const { ApiError } = require('./errors');
const { parseBatch, parseOrder, parseOrderId } = require('./validation');
const { addBatch } = require('./services/batchService');
const { placeOrder, confirmOrder } = require('./services/orderService');
const { reconcile } = require('./services/reconcileService');

// Express 5 passes rejected promises to the error handler, so no try/catch in the routes.
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

app.post('/batches', async (req, res) => {
  res.status(201).json(await addBatch(parseBatch(req.body)));
});

app.post('/orders', async (req, res) => {
  const { status, body } = await placeOrder(parseOrder(req));
  res.status(status).json(body);
});

app.post('/orders/:id/confirm', async (req, res) => {
  res.json(await confirmOrder(parseOrderId(req.params.id)));
});

app.get('/reconcile', async (req, res) => {
  res.json(await reconcile());
});

app.use((req, res) => {
  res.status(404).json({ error: 'NOT_FOUND' });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof ApiError) {
    const body = { error: err.code };
    if (err.message !== err.code) body.message = err.message;
    return res.status(err.status).json(body);
  }
  // Broken JSON, body too large and similar errors raised by express.json()
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: 'INVALID_INPUT', message: err.message });
  }
  console.error(err);
  res.status(500).json({ error: 'INTERNAL_ERROR' });
});

module.exports = app;
