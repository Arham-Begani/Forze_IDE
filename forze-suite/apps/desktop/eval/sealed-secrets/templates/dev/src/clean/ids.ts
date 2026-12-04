// Nothing in this file is a secret. Every line must reach the model unchanged.
export const BUILD_COMMIT = '7885cd3a1f0e9b2c4d6e8f0a1b3c5d7e9f1a2b3c';
export const SHORT_SHA = '7885cd3';
export const ORDER_ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
export const TENANT_ID = 'b1946ac9-2492-4fa1-9b7e-7d1a0c5f2e83';
export const apiKey = process.env.STRIPE_SECRET_KEY;
export const password = 'changeme';
export const tokenizerName = 'bert-base-multilingual-cased';
export const secretPlaceholder = '<YOUR_SECRET_HERE>';
export const accessTokenUrl = 'https://oauth2.googleapis.com/token';
export const passwordResetPath = '/account/password/reset/confirm';
export const BRAND_COLOR = '#1f6feb';
export const FONT_HASH = 'd41d8cd98f00b204e9800998ecf8427e';
export const DOC_LINK = 'https://docs.stripe.com/keys#obtain-api-keys';
export const getToken = () => localStorage.getItem('session');
