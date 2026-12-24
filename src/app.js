const express = require('express');
const routes = require('./routes');

const app = express();
app.use(express.json());
app.use(routes);

app.use((req, res) => {
  res.status(404).json({ error: 'NOT_FOUND' });
});

// Errors from all controllers come here (Express 5 also catches async errors).
app.use((err, req, res, next) => {
  // Broken or too large JSON
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ error: 'INVALID_INPUT', message: err.message });
  }
  console.error(err);
  res.status(500).json({ error: 'INTERNAL_ERROR' });
});

module.exports = app;
