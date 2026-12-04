// Calls go through our own proxy; the keys below were pasted in while debugging.
const SUPABASE_URL = 'https://qwertyuiopasdfgh.supabase.co';
const serviceKey = '{{S:jwt:svc}}';
export const OPENAI_KEY = '{{S:openai:web}}';

export const client = { url: SUPABASE_URL, headers: { Authorization: `Bearer ${serviceKey}` } };
