1. Install Node.js version 20.19 or later.
2. Start your local MongoDB server on port 27017.
3. Open the Backend folder in the terminal: cd Backend
4. Install the required packages: npm install
5. Run the tests: npm test
6. Start the server: npm start. The API will run at http://localhost:3000.
7. Add stock using POST /batches with product, grade, grams, and harvestedAt.
8. Create an order using POST /orders with the X-Distributor-Id and Idempotency-Key headers.
9. Confirm the order within 15 minutes using POST /orders/:id/confirm.
10. Check the stock using GET /reconcile. The response should show ok: true.
