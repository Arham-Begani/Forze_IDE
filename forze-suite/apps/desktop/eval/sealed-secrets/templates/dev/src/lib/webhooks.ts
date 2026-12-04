import crypto from 'node:crypto';

const twilioAccountSid = '{{S:twilio_sid:main}}';
const twilioAuthToken = '{{S:twilio_token:main}}';
const webhookSecret = '{{S:hex64:shipping_wh}}';

export function verify(body: string, signature: string) {
  const mac = crypto.createHmac('sha256', webhookSecret).update(body).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(signature));
}

export const twilio = { sid: twilioAccountSid, token: twilioAuthToken };
