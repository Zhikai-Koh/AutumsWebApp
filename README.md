# Autumn’s Bakehouse

## Local development

Install dependencies with `npm install`. Copy `.env.example` to `.env` and fill in the settings below. Start the storefront and API with `npm run dev`, then open `http://localhost:5173`.

## Stripe and pickup orders

Set `STRIPE_SECRET_KEY` to a Stripe test secret. Run the following in a second terminal and copy the signing secret it prints into `STRIPE_WEBHOOK_SECRET` in `.env`.

```powershell
stripe listen --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed --forward-to localhost:4242/api/stripe/webhook
```

Set `DATABASE_URL` to a PostgreSQL connection URL. The server creates its order and notification tables at startup. Restart `npm run dev` whenever you change `.env`.

The cart collects the customer's email, phone number, and requested pickup date before redirecting to Stripe. Dates are entered as DD/MM/YYYY and checked against the current date in Singapore. Mondays are closed. The server adds the `pickup_date` column to existing databases at startup. Earlier orders with `pickup_at` retain their original data. There is currently no preparation lead time or capacity limit.

## Email notifications

The server uses Resend to deliver customer confirmations and bakery order notifications. Set `RESEND_API_KEY` to your Resend API key and `EMAIL_FROM` to a sender on your verified domain, such as `Autumn’s Bakehouse <orders@your-domain.com>`.

Edit `BAKERY_EMAIL` to change the bakery recipient. It defaults to the tester address `zhikai2004@gmail.com` in Stripe test mode. Optional `NOTIFICATIONS_TEST_RECIPIENT` redirects both notifications to one address. Leave it empty or remove it to use the customer's entered email for confirmations.

The backend records each paid order and queues its two emails in the same database transaction. A background worker retries failed deliveries. The database tracks processed Stripe events and notification status across restarts.

## Local order dashboard

With `DATABASE_URL` configured, run `npm run admin` in a separate PowerShell window. Open `http://127.0.0.1:4343`. The dashboard shows the latest 200 orders and can filter them by order and payment status.

For paid orders, choose Pending preparation, Preparing, Ready for pickup, Collected or Cancelled and save the change. Payment status is read from the recorded Stripe events and cannot be edited in the dashboard. Cancelling an order here does not refund the payment.

This dashboard is for local testing only and has no staff login. Do not deploy `admin-server.mjs` as the online admin service. Choose an online access solution before making a staff dashboard public.

## Deployment

For a Render web service, use `npm install && npm run build` as the build command and `npm start` as the start command. Set `APP_URL` to the public HTTPS site URL and `DATABASE_URL` to the persistent PostgreSQL connection URL. Set the Stripe, Resend and email settings in the service environment.

For production, change `BAKERY_EMAIL` to the bakery’s real inbox and remove `NOTIFICATIONS_TEST_RECIPIENT` so customer confirmations reach customers. Use live Stripe keys and register a snapshot webhook destination at `<APP_URL>/api/stripe/webhook` for the three checkout events listed above. Set `STRIPE_WEBHOOK_SECRET` to that destination’s signing secret. The CLI listener is for local development.

Keep `.env` private. It is ignored by Git. Confirm the displayed starting prices and pickup arrangements before accepting live orders.
