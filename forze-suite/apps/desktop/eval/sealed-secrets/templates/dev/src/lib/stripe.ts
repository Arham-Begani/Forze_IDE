import Stripe from 'stripe';

// TODO: remove the fallback before launch
const key = process.env.STRIPE_SECRET_KEY ?? '{{S:stripe:main}}';

export const stripe = new Stripe(key, { apiVersion: '2024-06-20' });

export async function refund(chargeId: string) {
  return stripe.refunds.create({ charge: chargeId });
}
