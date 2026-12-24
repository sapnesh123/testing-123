// Creates 10 kg of stock, fires 50 parallel orders of 1 kg over HTTP and prints the result.
// Every run uses its own temporary database, so old stock can never change the numbers.
const mongoose = require('mongoose');
const config = require('../src/config');
const app = require('../src/app');
const { connect, disconnect } = require('../src/db');

const STOCK_GRAMS = 10_000;
const ORDER_GRAMS = 1_000;
const ORDERS = 50;

async function main() {
  await connect(config.mongoUri, { dbName: `race_${Date.now()}_${process.pid}` });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    await post(`${baseUrl}/batches`, {
      product: 'oyster',
      grade: 'A',
      grams: STOCK_GRAMS,
      harvestedAt: new Date().toISOString(),
    });

    const todayInIndia = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const order = {
      product: 'oyster',
      grade: 'A',
      grams: ORDER_GRAMS,
      deliveryDate: todayInIndia,
      allowPartial: false,
    };

    const started = Date.now();
    const responses = await Promise.all(
      Array.from({ length: ORDERS }, (_, i) =>
        post(`${baseUrl}/orders`, order, {
          'X-Distributor-Id': `race-${i}`,
          'Idempotency-Key': `race-${i}`,
        })
      )
    );
    const took = Date.now() - started;

    const accepted = responses.filter((r) => r.status === 201);
    const rejected = responses.filter((r) => r.status === 409);
    const other = ORDERS - accepted.length - rejected.length;
    const allocated = accepted
      .flatMap((r) => r.body.lines)
      .reduce((sum, line) => sum + line.grams, 0);
    const { ok } = await (await fetch(`${baseUrl}/reconcile`)).json();

    console.log(`Accepted: ${accepted.length}, rejected: ${rejected.length}, other: ${other}`);
    console.log(`Total allocated: ${allocated / 1000} kg of ${STOCK_GRAMS / 1000} kg (${took} ms)`);
    console.log(`Ledger matches stock: ${ok}`);

    const passed = allocated === STOCK_GRAMS && other === 0 && ok;
    console.log(passed ? 'PASS' : 'FAIL');
    if (!passed) process.exitCode = 1;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await disconnect();
  }
}

async function post(url, body, headers = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
