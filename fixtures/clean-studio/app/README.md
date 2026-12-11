# Stillwater Yoga

Class timetable, bookings and payments for a small yoga studio, with an AI helper that suggests a class.

## Setup

1. Copy `.env.example` to `.env.local`.
2. Put your Stripe secret key (it starts with `sk_live_`) in `STRIPE_SECRET_KEY`.
3. Put your Anthropic key in `ANTHROPIC_API_KEY`.
4. Run `npm run dev`.

Keys live only in `.env.local` and in the hosting dashboard, never in the code.
